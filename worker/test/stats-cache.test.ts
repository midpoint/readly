import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { apiFetch } from "./helpers";

// 混合夹具:无状态行 / 已读 / 未读 / 星标 / 稍后读,跨多个源与分类
interface Fixture {
  cat1: number;
  cat2: number;
  f1: number; // cat1
  f2: number; // cat1
  f3: number; // cat2
  f4: number; // 无分类
  ids: {
    unread: number[]; // 无状态行(未读)
    read: number[]; // 有状态行 is_read=1
    starred: number[]; // 已读+星标
    later: number[]; // 已读+稍后
    unreadWithState: number[]; // 有状态行 is_read=0
  };
}

async function seed(): Promise<Fixture> {
  const c1 = await env.DB.prepare("INSERT INTO categories (name, sort_order) VALUES ('科技', 1)").run();
  const c2 = await env.DB.prepare("INSERT INTO categories (name, sort_order) VALUES ('生活', 2)").run();
  const cat1 = Number(c1.meta.last_row_id);
  const cat2 = Number(c2.meta.last_row_id);
  const f1 = await env.DB.prepare("INSERT INTO feeds (url, title, category_id, sort_order) VALUES ('https://1/rss', 'F1', ?, 1)").bind(cat1).run();
  const f2 = await env.DB.prepare("INSERT INTO feeds (url, title, category_id, sort_order) VALUES ('https://2/rss', 'F2', ?, 2)").bind(cat1).run();
  const f3 = await env.DB.prepare("INSERT INTO feeds (url, title, category_id, sort_order) VALUES ('https://3/rss', 'F3', ?, 3)").bind(cat2).run();
  const f4 = await env.DB.prepare("INSERT INTO feeds (url, title, sort_order) VALUES ('https://4/rss', 'F4', 4)").run();

  const fx: Fixture = {
    cat1, cat2,
    f1: Number(f1.meta.last_row_id), f2: Number(f2.meta.last_row_id),
    f3: Number(f3.meta.last_row_id), f4: Number(f4.meta.last_row_id),
    ids: { unread: [], read: [], starred: [], later: [], unreadWithState: [] },
  };
  let n = 0;
  const mk = async (feedId: number, bucket: keyof Fixture["ids"], isRead: number, isStarred: number, isLater: number): Promise<void> => {
    const r = await env.DB.prepare(
      "INSERT INTO articles (feed_id, guid, title, published_at) VALUES (?, ?, ?, ?)"
    ).bind(feedId, `g${n}`, `t${n}`, `2026-10-01T00:00:${String(n).padStart(2, "0")}.000Z`).run();
    const id = Number(r.meta.last_row_id);
    fx.ids[bucket].push(id);
    if (isRead || isStarred || isLater) {
      await env.DB.prepare(
        "INSERT INTO article_states (article_id, is_read, is_starred, is_later) VALUES (?, ?, ?, ?)"
      ).bind(id, isRead, isStarred, isLater).run();
    }
    n++;
  };

  await mk(fx.f1, "unread", 0, 0, 0); // 无状态行
  await mk(fx.f1, "read", 1, 0, 0);
  await mk(fx.f2, "starred", 1, 1, 0);
  await mk(fx.f2, "later", 1, 0, 1);
  await mk(fx.f2, "unreadWithState", 0, 0, 0);
  await mk(fx.f3, "read", 1, 0, 0);
  await mk(fx.f4, "unread", 0, 0, 0); // 无分类源
  return fx;
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM article_states; DELETE FROM articles; DELETE FROM feeds; DELETE FROM categories; DELETE FROM settings;");
});

describe("/api/stats 与旧逻辑等价", () => {
  it("减法口径 = 逐条 LEFT JOIN 手算期望", async () => {
    const fx = await seed();
    // 旧口径:每个源/分类统计 COALESCE(is_read,0)=0 的文章数
    const expectedPerFeed: Record<string, number> = {};
    for (const id of [...fx.ids.unread, ...fx.ids.unreadWithState]) {
      const row = await env.DB.prepare("SELECT feed_id FROM articles WHERE id = ?").bind(id).first<{ feed_id: number }>();
      expectedPerFeed[String(row!.feed_id)] = (expectedPerFeed[String(row!.feed_id)] ?? 0) + 1;
    }
    const expectedPerCategory: Record<string, number> = {};
    for (const [feedKey, count] of Object.entries(expectedPerFeed)) {
      const row = await env.DB.prepare("SELECT category_id FROM feeds WHERE id = ?").bind(Number(feedKey)).first<{ category_id: number | null }>();
      if (row?.category_id != null) expectedPerCategory[String(row.category_id)] = (expectedPerCategory[String(row.category_id)] ?? 0) + count;
    }
    const expectedUnread = fx.ids.unread.length + fx.ids.unreadWithState.length;

    const stats = (await (await apiFetch("/api/stats")).json()) as {
      unreadTotal: number; starredTotal: number; laterTotal: number;
      perFeed: Record<string, number>; perCategory: Record<string, number>;
    };
    expect(stats.unreadTotal).toBe(expectedUnread);
    expect(stats.starredTotal).toBe(fx.ids.starred.length);
    expect(stats.laterTotal).toBe(fx.ids.later.length);
    expect(stats.perFeed).toEqual(expectedPerFeed);
    expect(stats.perCategory).toEqual(expectedPerCategory);
  });

  it("缓存:TTL 内第二次调用命中(直接验证接口层)", async () => {
    await seed();
    const first = await (await apiFetch("/api/stats")).json();
    // 缓存命中:改库后结果不变(证明走缓存)
    await env.DB.prepare("DELETE FROM article_states").run();
    const second = await (await apiFetch("/api/stats")).json();
    expect(second).toEqual(first);
  });
});