import { Hono } from "hono";
import type { Stats } from "@readly/shared";
import type { Env } from "../env";
import { cached } from "../lib/cache";
import { listFeeds, perFeedUnreadCounts } from "../lib/unread";
import { ok } from "../respond";

const stats = new Hono<{ Bindings: Env }>();

// 单用户部署(AUTH_TOKEN 单账号),120s 缓存按路径分 key,不按用户分。
const TTL_MS = 120_000;

async function compute(db: D1Database): Promise<Stats> {
  const [perFeed, starred, later, feeds] = await Promise.all([
    perFeedUnreadCounts(db),
    db.prepare("SELECT COUNT(*) c FROM article_states WHERE is_starred = 1").first<{ c: number }>(),
    db.prepare("SELECT COUNT(*) c FROM article_states WHERE is_later = 1").first<{ c: number }>(),
    listFeeds(db),
  ]);

  // 总量与分类计数由「每源未读」派生,不再对 articles 各扫一遍
  const categoryOf = new Map(feeds.results.map((f) => [f.id, f.category_id]));
  const perFeedMap: Record<number, number> = {};
  const perCategory: Record<number, number> = {};
  let unreadTotal = 0;
  for (const row of perFeed.results) {
    perFeedMap[row.feed_id] = row.c; // GROUP BY 只产生未读 > 0 的源,与旧行为一致
    unreadTotal += row.c;
    const cat = categoryOf.get(row.feed_id);
    if (cat !== null && cat !== undefined) perCategory[cat] = (perCategory[cat] ?? 0) + row.c;
  }

  return {
    unreadTotal,
    starredTotal: starred?.c ?? 0,
    laterTotal: later?.c ?? 0,
    perFeed: perFeedMap,
    perCategory,
  };
}

stats.get("/stats", async (c) => {
  const result = await cached<Stats>("stats", TTL_MS, () => compute(c.env.DB));
  return ok(c, result);
});

export default stats;