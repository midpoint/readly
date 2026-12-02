import { Hono, type Context } from "hono";
import type { Env } from "../env";
import { timingSafeEqualStr } from "../auth";
import { cached } from "../lib/cache";
import type { GReaderItemRow } from "../lib/greader";
import { listFeeds, perFeedUnreadCounts } from "../lib/unread";
import {
  KEPT_UNREAD,
  LABEL_PREFIX,
  READ_TAG,
  READING_LIST,
  STARRED_TAG,
  decodeCursor,
  deriveToken,
  encodeCursor,
  googleLoginToken,
  isoFromTimestampParam,
  loadCredentials,
  parseItemId,
  parseIntParam,
  toGReaderItem,
  unixSeconds,
} from "../lib/greader";

const NO_STORE = { "Cache-Control": "no-store" };
const greader = new Hono<{ Bindings: Env }>();

type Ctx = Context<{ Bindings: Env }>;

export interface MultiParams {
  add(key: string, value: string): void;
  get(key: string): string | undefined;
  getAll(key: string): string[];
}

function createMultiParams(): MultiParams {
  const map = new Map<string, string[]>();
  return {
    add(key, value) {
      const list = map.get(key) ?? [];
      list.push(value);
      map.set(key, list);
    },
    get(key) {
      return map.get(key)?.[0];
    },
    getAll(key) {
      return map.get(key) ?? [];
    },
  };
}

async function collectParams(c: Ctx): Promise<MultiParams> {
  const params = createMultiParams();
  new URL(c.req.url).searchParams.forEach((value, key) => params.add(key, value));
  if (c.req.method === "POST") {
    const contentType = c.req.header("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
      for (const [key, value] of Object.entries(body)) {
        if (typeof value === "string") params.add(key, value);
      }
    } else {
      const form = await c.req.raw.formData().catch(() => null);
      form?.forEach((value, key) => {
        if (typeof value === "string") params.add(key, value);
      });
    }
  }
  return params;
}

greader.use("/reader/*", async (c, next) => {
  const credentials = await loadCredentials(c.env.DB);
  const provided = googleLoginToken(c.req.header("Authorization"));
  if (!credentials || !provided) return c.text("Unauthorized", 401, NO_STORE);
  const expected = await deriveToken(credentials);
  if (!timingSafeEqualStr(provided, expected)) return c.text("Unauthorized", 401, NO_STORE);
  return next();
});

greader.on(["GET", "POST"], "/accounts/ClientLogin", async (c) => {
  const credentials = await loadCredentials(c.env.DB);
  const params = await collectParams(c);
  if (
    !credentials ||
    params.get("Email") !== credentials.username ||
    params.get("Passwd") !== credentials.password
  ) {
    return c.text("Unauthorized", 401, NO_STORE);
  }
  const token = await deriveToken(credentials);
  if (params.get("output") === "json") {
    return c.json({ SID: token, LSID: token, Auth: token }, 200, NO_STORE);
  }
  return c.text(`SID=${token}\nLSID=${token}\nAuth=${token}\n`, 200, NO_STORE);
});

greader.get("/reader/api/0/token", async (c) => {
  const credentials = await loadCredentials(c.env.DB);
  if (!credentials) return c.text("Unauthorized", 401, NO_STORE);
  return c.text(await deriveToken(credentials), 200, NO_STORE);
});

greader.get("/reader/api/0/user-info", async (c) => {
  const credentials = await loadCredentials(c.env.DB);
  if (!credentials) return c.text("Unauthorized", 401, NO_STORE);
  return c.json(
    {
      userId: "1",
      userName: credentials.username,
      userProfileId: "1",
      userEmail: credentials.username,
      isBloggerUser: false,
      signupTimeSec: 0,
      isMultiLoginEnabled: false,
    },
    200,
    NO_STORE
  );
});

function usec(iso: string | null): string {
  const seconds = unixSeconds(iso);
  return seconds > 0 ? String(seconds * 1000000) : "0";
}

greader.get("/reader/api/0/subscription/list", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT f.id, f.url, f.site_url, f.title, f.icon_url, f.category_id, c.name AS category_name
     FROM feeds f LEFT JOIN categories c ON c.id = f.category_id
     ORDER BY f.sort_order, f.id`
  ).all<{
    id: number;
    url: string;
    site_url: string | null;
    title: string;
    icon_url: string | null;
    category_id: number | null;
    category_name: string | null;
  }>();
  return c.json(
    {
      subscriptions: rows.results.map((row) => ({
        id: `feed/${row.id}`,
        title: row.title,
        url: row.url,
        htmlUrl: row.site_url ?? "",
        iconUrl: row.icon_url ?? "",
        categories: row.category_name
          ? [{ id: `${LABEL_PREFIX}${row.category_name}`, label: row.category_name, type: "folder" }]
          : [],
      })),
    },
    200,
    NO_STORE
  );
});

greader.get("/reader/api/0/tag/list", async (c) => {
  const rows = await c.env.DB.prepare("SELECT name FROM categories ORDER BY sort_order, id").all<{ name: string }>();
  return c.json(
    {
      tags: [
        { id: STARRED_TAG },
        { id: READ_TAG },
        { id: READING_LIST },
        { id: KEPT_UNREAD },
        ...rows.results.map((row) => ({ id: `${LABEL_PREFIX}${row.name}`, label: row.name, type: "folder" })),
      ],
    },
    200,
    NO_STORE
  );
});

interface UnreadCountRow {
  id: string;
  count: number;
  newestItemTimestampUsec: string;
}

// 未读只算一次:每源未读走一次覆盖索引遍历(见 lib/unread.ts),
// 总量 = 各源之和,分类 = 各源之和/最大值,均不在 articles 上重复扫描。
// 每源最新时间用索引定位(MAX 走 idx_articles_feed,每源约 1 行),
// 而 GROUP BY MAX 会扫完整张索引(实测 20k 行),故按源批量查询。
// 响应结构与旧实现逐字段一致。
async function computeUnreadCount(db: D1Database, includeEmpty: boolean): Promise<{ max: number; unreadcounts: UnreadCountRow[] }> {
  const [perFeed, feeds, categories, newestGlobal] = await Promise.all([
    perFeedUnreadCounts(db),
    listFeeds(db),
    db.prepare("SELECT id, name FROM categories ORDER BY sort_order, id").all<{ id: number; name: string }>(),
    db.prepare("SELECT MAX(published_at) newest FROM articles").first<{ newest: string | null }>(),
  ]);

  // 每源最新时间:逐源 MAX 走索引,批量为一次往返
  const newestResults = await db.batch<{ newest: string | null }>(
    feeds.results.map((f) =>
      db.prepare("SELECT MAX(published_at) newest FROM articles WHERE feed_id = ?").bind(f.id)
    )
  );
  const newestByFeed = new Map<number, string | null>(
    feeds.results.map((f, i) => [f.id, newestResults[i]?.results[0]?.newest ?? null])
  );

  const unreadByFeed = new Map<number, number>(perFeed.results.map((r) => [r.feed_id, r.c]));
  let unreadTotal = 0;
  for (const row of perFeed.results) unreadTotal += row.c;

  // 分类未读 = 其下各源未读之和;分类最新 = 其下「全部源」(含零未读)最新时间的最大值
  const categoryUnread = new Map<number, number>();
  const categoryNewest = new Map<number, string | null>();
  for (const f of feeds.results) {
    if (f.category_id === null) continue;
    categoryUnread.set(f.category_id, (categoryUnread.get(f.category_id) ?? 0) + (unreadByFeed.get(f.id) ?? 0));
    const newest = newestByFeed.get(f.id) ?? null;
    const prev = categoryNewest.get(f.category_id) ?? null;
    if (newest && (!prev || newest > prev)) categoryNewest.set(f.category_id, newest);
  }

  const unreadcounts: UnreadCountRow[] = [];
  for (const f of feeds.results) {
    const count = unreadByFeed.get(f.id) ?? 0;
    if (includeEmpty || count > 0) {
      unreadcounts.push({
        id: `feed/${f.id}`,
        count,
        newestItemTimestampUsec: usec(newestByFeed.get(f.id) ?? null),
      });
    }
  }
  for (const label of categories.results) {
    const count = categoryUnread.get(label.id) ?? 0;
    if (includeEmpty || count > 0) {
      unreadcounts.push({
        id: `${LABEL_PREFIX}${label.name}`,
        count,
        newestItemTimestampUsec: usec(categoryNewest.get(label.id) ?? null),
      });
    }
  }
  unreadcounts.push({
    id: READING_LIST,
    count: unreadTotal,
    // 全局最新时间直接取聚合值(与旧实现一致,不受孤儿文章影响)
    newestItemTimestampUsec: usec(newestGlobal?.newest ?? null),
  });
  return { max: unreadTotal, unreadcounts };
}

greader.get("/reader/api/0/unread-count", async (c) => {
  const includeEmpty = c.req.query("all") === "1";
  // 单用户部署(greader_auth 单账号),缓存按「路径+all」分 key,不按用户分
  const key = `greader:unread-count:${includeEmpty ? "all" : "default"}`;
  const payload = await cached(key, 120_000, () => computeUnreadCount(c.env.DB, includeEmpty));
  return c.json(payload, 200, NO_STORE);
});

interface StreamFilter {
  empty?: boolean;
  feedId?: number;
  categoryName?: string;
  starred?: boolean;
}

function parseStream(raw: string): StreamFilter {
  const stream = raw.trim();
  const state = /^user\/[^/]+\/state\/com\.google\/(.+)$/.exec(stream);
  if (state) {
    if (state[1] === "reading-list" || state[1] === "read" || state[1] === "kept-unread") return {};
    if (state[1] === "starred") return { starred: true };
    return { empty: true };
  }
  const label = /^user\/[^/]+\/label\/(.+)$/.exec(stream);
  if (label) return { categoryName: label[1] };
  if (stream.startsWith("feed/")) {
    const id = Number(stream.slice("feed/".length));
    return Number.isInteger(id) && id > 0 ? { feedId: id } : { empty: true };
  }
  return { empty: true };
}

const ITEM_SELECT = `
  SELECT a.id, a.feed_id, f.title AS feed_title, f.site_url AS feed_site_url,
         c.name AS category_name, a.title, a.author, a.url, a.published_at,
         a.excerpt, a.content, a.content_full,
         COALESCE(s.is_read, 0) AS is_read, COALESCE(s.is_starred, 0) AS is_starred
  FROM articles a
  JOIN feeds f ON f.id = a.feed_id
  LEFT JOIN categories c ON c.id = f.category_id
  LEFT JOIN article_states s ON s.article_id = a.id`;

function streamLimit(params: MultiParams): number {
  return parseIntParam(params.get("n"), 20, 1, 1000);
}

function isAscending(params: MultiParams): boolean {
  return params.get("r") === "o";
}

function buildStreamWhere(
  stream: StreamFilter,
  params: MultiParams,
  cursor: { publishedAt: string; id: number } | null,
  ascending: boolean
): { where: string[]; binds: (string | number)[] } {
  const where: string[] = [];
  const binds: (string | number)[] = [];
  if (stream.empty) where.push("0");
  if (stream.feedId !== undefined) {
    where.push("a.feed_id = ?");
    binds.push(stream.feedId);
  }
  if (stream.categoryName !== undefined) {
    where.push("c.name = ?");
    binds.push(stream.categoryName);
  }
  if (stream.starred) where.push("COALESCE(s.is_starred, 0) = 1");
  if (params.getAll("it").includes(READ_TAG)) where.push("COALESCE(s.is_read, 0) = 1");
  if (params.getAll("it").includes(STARRED_TAG)) where.push("COALESCE(s.is_starred, 0) = 1");
  if (params.getAll("xt").includes(READ_TAG)) where.push("COALESCE(s.is_read, 0) = 0");
  if (params.getAll("xt").includes(STARRED_TAG)) where.push("COALESCE(s.is_starred, 0) = 0");
  const otIso = isoFromTimestampParam(params.get("ot"));
  if (otIso) {
    where.push("a.published_at >= ?");
    binds.push(otIso);
  }
  const ntIso = isoFromTimestampParam(params.get("nt"));
  if (ntIso) {
    where.push("a.published_at <= ?");
    binds.push(ntIso);
  }
  if (cursor) {
    const op = ascending ? ">" : "<";
    where.push(`(a.published_at ${op} ? OR (a.published_at = ? AND a.id ${op} ?))`);
    binds.push(cursor.publishedAt, cursor.publishedAt, cursor.id);
  }
  return { where, binds };
}

greader.get("/reader/api/0/stream/items/ids", async (c) => {
  const params = await collectParams(c);
  const streamId = params.get("s");
  if (!streamId) return c.json({ itemRefs: [] }, 200, NO_STORE);
  const stream = parseStream(streamId);
  const limit = streamLimit(params);
  const ascending = isAscending(params);
  const cursor = decodeCursor(params.get("c"));
  const { where, binds } = buildStreamWhere(stream, params, cursor, ascending);
  const order = ascending ? "ASC" : "DESC";
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.published_at FROM articles a
     JOIN feeds f ON f.id = a.feed_id
     LEFT JOIN categories c ON c.id = f.category_id
     LEFT JOIN article_states s ON s.article_id = a.id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY a.published_at ${order}, a.id ${order}
     LIMIT ?`
  )
    .bind(...binds, limit + 1)
    .all<{ id: number; published_at: string }>();
  const hasMore = rows.results.length > limit;
  const pageRows = hasMore ? rows.results.slice(0, limit) : rows.results;
  const last = pageRows[pageRows.length - 1];
  const payload: { itemRefs: { id: string }[]; continuation?: string } = {
    itemRefs: pageRows.map((row) => ({ id: String(row.id) })),
  };
  if (hasMore && last) payload.continuation = encodeCursor(last.published_at, last.id);
  return c.json(payload, 200, NO_STORE);
});

greader.on(["GET", "POST"], "/reader/api/0/stream/contents/*", async (c) => {
  const params = await collectParams(c);
  const prefix = "/reader/api/0/stream/contents/";
  const rawStream = c.req.path.startsWith(prefix) ? c.req.path.slice(prefix.length) : "";
  let streamId: string;
  try {
    streamId = decodeURIComponent(rawStream || params.get("s") || "");
  } catch {
    streamId = rawStream || params.get("s") || "";
  }
  const stream = parseStream(streamId);
  const limit = streamLimit(params);
  const ascending = isAscending(params);
  const cursor = decodeCursor(params.get("c"));
  const { where, binds } = buildStreamWhere(stream, params, cursor, ascending);
  const order = ascending ? "ASC" : "DESC";
  const rows = await c.env.DB.prepare(
    `${ITEM_SELECT}
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY a.published_at ${order}, a.id ${order}
     LIMIT ?`
  )
    .bind(...binds, limit + 1)
    .all<GReaderItemRow>();
  const hasMore = rows.results.length > limit;
  const pageRows = hasMore ? rows.results.slice(0, limit) : rows.results;
  const last = pageRows[pageRows.length - 1];
  const payload: Record<string, unknown> = {
    id: streamId,
    updated: Math.floor(Date.now() / 1000),
    items: pageRows.map(toGReaderItem),
  };
  if (hasMore && last) payload.continuation = encodeCursor(last.published_at, last.id);
  return c.json(payload, 200, NO_STORE);
});

greader.on(["GET", "POST"], "/reader/api/0/stream/items/contents", async (c) => {
  const params = await collectParams(c);
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const raw of params.getAll("i")) {
    const id = parseItemId(raw);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= 1000) break;
  }
  if (ids.length === 0) return c.json({ items: [] }, 200, NO_STORE);
  // 用 json_each 传数组,规避 D1 单条 SQL 100 个绑定参数的限制(支持一次取 1000 条)
  const rows = await c.env.DB.prepare(`${ITEM_SELECT} WHERE a.id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids))
    .all<GReaderItemRow>();
  const byId = new Map(rows.results.map((row) => [row.id, row]));
  return c.json(
    {
      items: ids
        .map((id) => byId.get(id))
        .filter((row): row is GReaderItemRow => row !== undefined)
        .map(toGReaderItem),
    },
    200,
    NO_STORE
  );
});

async function upsertReadState(db: D1Database, ids: number[], read: boolean): Promise<void> {
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  const jsonIds = JSON.stringify(ids);
  if (read) {
    await db
      .prepare(
        `INSERT INTO article_states (article_id, is_read, read_at, updated_at)
         SELECT a.id, 1, ?, ? FROM articles a
         WHERE a.id IN (SELECT value FROM json_each(?))
         ON CONFLICT(article_id) DO UPDATE SET
           is_read = 1, read_at = COALESCE(read_at, excluded.read_at), updated_at = excluded.updated_at`
      )
      .bind(now, now, jsonIds)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO article_states (article_id, is_read, read_at, updated_at)
         SELECT a.id, 0, NULL, ? FROM articles a
         WHERE a.id IN (SELECT value FROM json_each(?))
         ON CONFLICT(article_id) DO UPDATE SET
           is_read = 0, read_at = NULL, updated_at = excluded.updated_at`
      )
      .bind(now, jsonIds)
      .run();
  }
}

async function upsertStarredState(db: D1Database, ids: number[], starred: boolean): Promise<void> {
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  const jsonIds = JSON.stringify(ids);
  if (starred) {
    await db
      .prepare(
        `INSERT INTO article_states (article_id, is_starred, starred_at, updated_at)
         SELECT a.id, 1, ?, ? FROM articles a
         WHERE a.id IN (SELECT value FROM json_each(?))
         ON CONFLICT(article_id) DO UPDATE SET
           is_starred = 1, starred_at = COALESCE(starred_at, excluded.starred_at), updated_at = excluded.updated_at`
      )
      .bind(now, now, jsonIds)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO article_states (article_id, is_starred, starred_at, updated_at)
         SELECT a.id, 0, NULL, ? FROM articles a
         WHERE a.id IN (SELECT value FROM json_each(?))
         ON CONFLICT(article_id) DO UPDATE SET
           is_starred = 0, starred_at = NULL, updated_at = excluded.updated_at`
      )
      .bind(now, jsonIds)
      .run();
  }
}

greader.post("/reader/api/0/edit-tag", async (c) => {
  const params = await collectParams(c);
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const raw of params.getAll("i")) {
    const id = parseItemId(raw);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= 1000) break;
  }
  const adds = params.getAll("a");
  const removes = params.getAll("r");
  if (ids.length > 0) {
    if (adds.includes(READ_TAG)) await upsertReadState(c.env.DB, ids, true);
    if (adds.includes(STARRED_TAG)) await upsertStarredState(c.env.DB, ids, true);
    if (removes.includes(READ_TAG)) await upsertReadState(c.env.DB, ids, false);
    if (removes.includes(STARRED_TAG)) await upsertStarredState(c.env.DB, ids, false);
  }
  return c.text("OK", 200, NO_STORE);
});

greader.post("/reader/api/0/mark-all-as-read", async (c) => {
  const params = await collectParams(c);
  const stream = parseStream(params.get("s") ?? "");
  if (stream.empty) return c.text("OK", 200, NO_STORE);
  const now = new Date().toISOString();
  const cutoff = isoFromTimestampParam(params.get("ts")) ?? now;

  const where: string[] = [
    "COALESCE((SELECT is_read FROM article_states WHERE article_id = a.id), 0) = 0",
    "a.published_at < ?",
  ];
  const binds: (string | number)[] = [now, now, cutoff];
  let join = "";
  if (stream.feedId !== undefined) {
    where.push("a.feed_id = ?");
    binds.push(stream.feedId);
  }
  if (stream.categoryName !== undefined) {
    join = " JOIN feeds f ON f.id = a.feed_id JOIN categories c ON c.id = f.category_id";
    where.push("c.name = ?");
    binds.push(stream.categoryName);
  }
  if (stream.starred) {
    where.push("COALESCE((SELECT is_starred FROM article_states WHERE article_id = a.id), 0) = 1");
  }

  await c.env.DB.prepare(
    `INSERT INTO article_states (article_id, is_read, read_at, updated_at)
     SELECT a.id, 1, ?, ? FROM articles a${join}
     WHERE ${where.join(" AND ")}
     ON CONFLICT(article_id) DO UPDATE SET
       is_read = 1, read_at = excluded.read_at, updated_at = excluded.updated_at`
  )
    .bind(...binds)
    .run();
  return c.text("OK", 200, NO_STORE);
});

export default greader;
