import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { GREADER_USERNAME, SETTING_KEYS } from "@readly/shared";
import { deriveToken } from "../src/lib/greader";
import { putSetting } from "../src/lib/settings";

const PASSWORD = "0123456789abcdef0123456789abcdef";
let token = "";

async function enable(): Promise<void> {
  await putSetting(env.DB, SETTING_KEYS.greaderAuth, { username: GREADER_USERNAME, password: PASSWORD });
  token = await deriveToken({ username: GREADER_USERNAME, password: PASSWORD });
}

function authed(path: string): Promise<Response> {
  return SELF.fetch(`http://example.com${path}`, { headers: { Authorization: `GoogleLogin auth=${token}` } });
}

interface UnreadCount {
  max: number;
  unreadcounts: { id: string; count: number; newestItemTimestampUsec: string }[];
}

async function insertArticle(feedId: number, guid: string, publishedAt: string): Promise<number> {
  const r = await env.DB.prepare(
    "INSERT INTO articles (feed_id, guid, title, published_at) VALUES (?, ?, ?, ?)"
  ).bind(feedId, guid, guid, publishedAt).run();
  return Number(r.meta.last_row_id);
}
async function read(id: number): Promise<void> {
  await env.DB.prepare("INSERT INTO article_states (article_id, is_read) VALUES (?, 1)").bind(id).run();
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM article_states; DELETE FROM articles; DELETE FROM feeds; DELETE FROM categories; DELETE FROM settings;");
  token = "";
});

describe("unread-count 与旧逻辑等价 + 缓存", () => {
  it("feed/label/reading-list 计数与 newest 与逐条旧子查询一致;all=1 含零未读", async () => {
    await enable();
    const catA = await env.DB.prepare("INSERT INTO categories (name, sort_order) VALUES ('科技', 1)").run();
    const catB = await env.DB.prepare("INSERT INTO categories (name, sort_order) VALUES ('生活', 2)").run();
    const catAId = Number(catA.meta.last_row_id);
    const catBId = Number(catB.meta.last_row_id);
    const f1 = await env.DB.prepare("INSERT INTO feeds (url, title, category_id, sort_order) VALUES ('https://1/rss', 'F1', ?, 1)").bind(catAId).run();
    const f2 = await env.DB.prepare("INSERT INTO feeds (url, title, category_id, sort_order) VALUES ('https://2/rss', 'F2', ?, 2)").bind(catAId).run();
    const f3 = await env.DB.prepare("INSERT INTO feeds (url, title, category_id, sort_order) VALUES ('https://3/rss', 'F3', ?, 3)").bind(catBId).run();
    const f4 = await env.DB.prepare("INSERT INTO feeds (url, title, sort_order) VALUES ('https://4/rss', 'F4', 4)").run();
    const ids = {
      f1: Number(f1.meta.last_row_id), f2: Number(f2.meta.last_row_id),
      f3: Number(f3.meta.last_row_id), f4: Number(f4.meta.last_row_id),
    };

    const a1 = await insertArticle(ids.f1, "a1", "2026-10-01T00:00:01.000Z");
    await insertArticle(ids.f1, "a2", "2026-10-01T00:00:02.000Z"); // 留未读
    const b1 = await insertArticle(ids.f2, "b1", "2026-10-01T00:00:03.000Z");
    const c1 = await insertArticle(ids.f3, "c1", "2026-10-01T00:00:04.000Z"); // 留未读
    await insertArticle(ids.f4, "d1", "2026-10-01T00:00:05.000Z"); // 留未读
    await read(a1);
    await read(b1);

    const normal = (await (await authed("/reader/api/0/unread-count")).json()) as UnreadCount;
    // 手工期望:feed1=1,feed2=0,feed3=1,feed4=1;科技=1(源1+源2),生活=1;总量=3
    expect(normal.max).toBe(3);
    expect(normal.unreadcounts).toEqual([
      { id: `feed/${ids.f1}`, count: 1, newestItemTimestampUsec: "1790812802000000" },
      { id: `feed/${ids.f3}`, count: 1, newestItemTimestampUsec: "1790812804000000" },
      { id: `feed/${ids.f4}`, count: 1, newestItemTimestampUsec: "1790812805000000" },
      // 分类 newest 取该分类下「全部」文章的最新时间(旧子查询口径),含零未读源的文章
      { id: "user/-/label/科技", count: 1, newestItemTimestampUsec: "1790812803000000" },
      { id: "user/-/label/生活", count: 1, newestItemTimestampUsec: "1790812804000000" },
      { id: "user/-/state/com.google/reading-list", count: 3, newestItemTimestampUsec: "1790812805000000" },
    ]);

    const withAll = (await (await authed("/reader/api/0/unread-count?all=1")).json()) as UnreadCount;
    expect(withAll.max).toBe(3);
    const allIds = withAll.unreadcounts.map((u) => u.id);
    expect(allIds).toContain(`feed/${ids.f2}`); // 零未读源,仅 all=1 时出现
    expect(withAll.unreadcounts.find((u) => u.id === `feed/${ids.f2}`)!.count).toBe(0);
  });

  it("缓存:TTL 内第二次调用命中(改库后结果不变)", async () => {
    await enable();
    const f1 = await env.DB.prepare("INSERT INTO feeds (url, title, sort_order) VALUES ('https://1/rss', 'F1', 1)").run();
    const id = Number(f1.meta.last_row_id);
    await insertArticle(id, "a1", "2026-10-01T00:00:01.000Z");

    const first = (await (await authed("/reader/api/0/unread-count")).json()) as UnreadCount;
    expect(first.max).toBe(1);
    await env.DB.prepare("DELETE FROM articles").run(); // 改库后命中缓存应仍返回旧值
    const second = (await (await authed("/reader/api/0/unread-count")).json()) as UnreadCount;
    expect(second).toEqual(first);
  });
});