import { Hono } from "hono";
import type { PodcastSummary } from "@readly/shared";
import type { Env } from "../env";
import { ok } from "../respond";

const podcasts = new Hono<{ Bindings: Env }>();

interface PodcastRow {
  feed_id: number;
  title: string;
  author: string | null;
  description: string | null;
  site_url: string | null;
  icon_url: string | null;
  latest_image_url: string | null;
  audio_proxy: number;
  episode_count: number;
  unread_count: number;
  latest_published_at: string;
}

// 节目是「存在音频单集的订阅源」的派生视图,不单独建表。
podcasts.get("/podcasts", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT
       f.id AS feed_id,
       f.title,
       f.author,
       f.description,
       f.site_url,
       f.icon_url,
       f.audio_proxy,
       COUNT(a.id) AS episode_count,
       SUM(CASE WHEN COALESCE(s.is_read, 0) = 0 THEN 1 ELSE 0 END) AS unread_count,
       MAX(a.published_at) AS latest_published_at,
       (
         SELECT a2.image_url FROM articles a2
         WHERE a2.feed_id = f.id AND a2.audio_url IS NOT NULL AND a2.image_url IS NOT NULL
         ORDER BY a2.published_at DESC, a2.id DESC LIMIT 1
       ) AS latest_image_url
     FROM feeds f
     JOIN articles a ON a.feed_id = f.id AND a.audio_url IS NOT NULL
     LEFT JOIN article_states s ON s.article_id = a.id
     GROUP BY f.id
     ORDER BY latest_published_at DESC, f.id DESC`
  ).all<PodcastRow>();

  const items: PodcastSummary[] = rows.results.map((row) => ({
    feedId: row.feed_id,
    title: row.title,
    author: row.author,
    description: row.description,
    siteUrl: row.site_url,
    coverUrl: row.icon_url ?? row.latest_image_url,
    audioProxy: row.audio_proxy === 1,
    episodeCount: row.episode_count,
    unreadCount: row.unread_count,
    latestPublishedAt: row.latest_published_at,
  }));
  return ok(c, items);
});

export default podcasts;
