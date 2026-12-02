import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { SETTING_KEYS } from "@readly/shared";
import { cleanupOldArticles } from "../src/lib/retention";
import { putSetting } from "../src/lib/settings";

const NOW = new Date("2026-12-02T00:00:00.000Z");
const OLD = "2020-01-01T00:00:00.000Z"; // 远早于任何保留期
const NEW = "2026-11-30T00:00:00.000Z"; // 刚过保留期的临界点之外

async function insertFeed(): Promise<number> {
  const r = await env.DB.prepare("INSERT INTO feeds (url, title) VALUES ('https://r.example.com/rss', 'F')").run();
  return Number(r.meta.last_row_id);
}
async function insertArticle(feedId: number, guid: string, publishedAt: string): Promise<number> {
  const r = await env.DB.prepare(
    "INSERT INTO articles (feed_id, guid, title, published_at) VALUES (?, ?, ?, ?)"
  ).bind(feedId, guid, guid, publishedAt).run();
  return Number(r.meta.last_row_id);
}
async function setStates(id: number, patch: { is_read?: number; is_starred?: number; is_later?: number }): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO article_states (article_id, is_read, is_starred, is_later, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(id, patch.is_read ?? 0, patch.is_starred ?? 0, patch.is_later ?? 0, now)
    .run();
}
async function remaining(): Promise<number> {
  return (await env.DB.prepare("SELECT COUNT(*) c FROM articles").first<{ c: number }>())!.c;
}
async function remainingStates(): Promise<number> {
  return (await env.DB.prepare("SELECT COUNT(*) c FROM article_states").first<{ c: number }>())!.c;
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM article_states; DELETE FROM articles; DELETE FROM feeds; DELETE FROM settings;");
});

describe("cleanupOldArticles", () => {
  it("只删「已读 + 未星标 + 未稍后 + 超期」的文章;未读/无状态/星标/稍后/未到期保留", async () => {
    const feed = await insertFeed();
    const doomed = await insertArticle(feed, "doomed", OLD); // 已读且超期 → 删
    const noState = await insertArticle(feed, "nostate", OLD); // 无状态行(未读)→ 留
    const unread = await insertArticle(feed, "unread", OLD); // 有行但未读 → 留
    const starred = await insertArticle(feed, "starred", OLD); // 已读+星标 → 留
    const later = await insertArticle(feed, "later", OLD); // 已读+稍后 → 留
    const fresh = await insertArticle(feed, "fresh", NEW); // 已读但未到期 → 留

    await setStates(doomed, { is_read: 1 });
    await setStates(unread, { is_read: 0 });
    await setStates(starred, { is_read: 1, is_starred: 1 });
    await setStates(later, { is_read: 1, is_later: 1 });
    await setStates(fresh, { is_read: 1 });

    const result = await cleanupOldArticles(env.DB, { now: NOW });
    expect(result).toEqual({ deleted: 1 });
    expect(await remaining()).toBe(5);
    // 状态行随文章一并删除
    expect(await remainingStates()).toBe(4); // doomed 的状态行已删,其余 4 条保留
    // 被删的确实是 doomed
    const ids = (await env.DB.prepare("SELECT id FROM articles ORDER BY id").all<{ id: number }>()).results.map((r) => r.id);
    expect(ids).not.toContain(doomed);
    expect(ids).toContain(noState);
    expect(ids).toContain(unread);
    expect(ids).toContain(starred);
    expect(ids).toContain(later);
    expect(ids).toContain(fresh);
  });

  it("retention_days = 0 视为禁用,不删任何行", async () => {
    const feed = await insertFeed();
    const a = await insertArticle(feed, "a", OLD);
    await setStates(a, { is_read: 1 });
    await putSetting(env.DB, SETTING_KEYS.retentionDays, 0);

    const result = await cleanupOldArticles(env.DB, { now: NOW });
    expect(result).toEqual({ deleted: 0, disabled: true });
    expect(await remaining()).toBe(1);
  });

  it("分批上限生效:单轮删除量 ≤ batchSize × maxBatches", async () => {
    const feed = await insertFeed();
    for (let i = 0; i < 25; i++) {
      const id = await insertArticle(feed, `a${i}`, OLD);
      await setStates(id, { is_read: 1 });
    }
    const result = await cleanupOldArticles(env.DB, { now: NOW, batchSize: 4, maxBatches: 2 });
    expect(result.deleted).toBe(8); // 2 批 × 每批 4
    expect(await remaining()).toBe(17); // 25 - 8
  });

  it("未设置 retention_days 时默认 90 天", async () => {
    const feed = await insertFeed();
    const old = await insertArticle(feed, "old", "2026-09-01T00:00:00.000Z"); // 超过 90 天
    const recent = await insertArticle(feed, "recent", "2026-11-20T00:00:00.000Z"); // 未超过
    await setStates(old, { is_read: 1 });
    await setStates(recent, { is_read: 1 });

    const result = await cleanupOldArticles(env.DB, { now: NOW });
    expect(result.deleted).toBe(1);
    expect(await remaining()).toBe(1);
  });
});