import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { apiFetch } from "./helpers";

beforeEach(async () => {
  await env.DB.exec("DELETE FROM article_states; DELETE FROM articles; DELETE FROM feeds; DELETE FROM categories; DELETE FROM settings;");
});

async function insertFeed(fields: { url: string; title: string; author?: string | null; icon?: string | null; audioProxy?: boolean }): Promise<number> {
  const res = await env.DB.prepare("INSERT INTO feeds (url, title, author, icon_url, audio_proxy) VALUES (?, ?, ?, ?, ?)")
    .bind(fields.url, fields.title, fields.author ?? null, fields.icon ?? null, fields.audioProxy ? 1 : 0)
    .run();
  return Number(res.meta.last_row_id);
}

async function insertArticle(feedId: number, fields: { guid: string; publishedAt: string; audio?: boolean; image?: string | null }): Promise<number> {
  const res = await env.DB.prepare(
    "INSERT INTO articles (feed_id, guid, title, published_at, audio_url, audio_type, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(
      feedId,
      fields.guid,
      `单集 ${fields.guid}`,
      fields.publishedAt,
      fields.audio ? `https://cdn.example.com/${fields.guid}.mp3` : null,
      fields.audio ? "audio/mpeg" : null,
      fields.image ?? null
    )
    .run();
  return Number(res.meta.last_row_id);
}

describe("podcasts API", () => {
  it("只聚合存在音频单集的源,计数/未读/最近时间正确", async () => {
    const pod = await insertFeed({ url: "https://pod.example.com/rss", title: "播客甲", author: "主播甲", audioProxy: true });
    const e1 = await insertArticle(pod, { guid: "e1", publishedAt: "2025-10-11T08:00:00.000Z", audio: true });
    await insertArticle(pod, { guid: "e2", publishedAt: "2025-10-13T08:00:00.000Z", audio: true });
    await insertArticle(pod, { guid: "note", publishedAt: "2025-10-14T08:00:00.000Z" }); // 普通文章:不计入

    const blog = await insertFeed({ url: "https://blog.example.com/rss", title: "普通源" });
    await insertArticle(blog, { guid: "b1", publishedAt: "2025-10-20T08:00:00.000Z" });

    await env.DB.prepare("INSERT INTO article_states (article_id, is_read) VALUES (?, 1)").bind(e1).run();

    const res = await apiFetch("/api/podcasts");
    expect(res.status).toBe(200);
    const items = (await res.json()) as {
      feedId: number;
      title: string;
      author: string | null;
      coverUrl: string | null;
      audioProxy: boolean;
      episodeCount: number;
      unreadCount: number;
      latestPublishedAt: string;
    }[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      feedId: pod,
      title: "播客甲",
      author: "主播甲",
      audioProxy: true,
      episodeCount: 2,
      unreadCount: 1,
      latestPublishedAt: "2025-10-13T08:00:00.000Z",
    });
  });

  it("封面优先取源图标,缺失时回退到最新带图单集", async () => {
    const withIcon = await insertFeed({ url: "https://a.example.com/rss", title: "有图标", icon: "https://a.example.com/icon.png" });
    await insertArticle(withIcon, { guid: "a1", publishedAt: "2025-10-10T08:00:00.000Z", audio: true, image: "https://a.example.com/e.jpg" });

    const noIcon = await insertFeed({ url: "https://b.example.com/rss", title: "无图标" });
    await insertArticle(noIcon, { guid: "b1", publishedAt: "2025-10-11T08:00:00.000Z", audio: true, image: "https://b.example.com/old.jpg" });
    await insertArticle(noIcon, { guid: "b2", publishedAt: "2025-10-12T08:00:00.000Z", audio: true, image: "https://b.example.com/new.jpg" });

    const items = (await (await apiFetch("/api/podcasts")).json()) as { feedId: number; coverUrl: string | null }[];
    expect(items.find((i) => i.feedId === withIcon)!.coverUrl).toBe("https://a.example.com/icon.png");
    expect(items.find((i) => i.feedId === noIcon)!.coverUrl).toBe("https://b.example.com/new.jpg");
  });

  it("按最新单集时间倒序;全无音频时返回空数组", async () => {
    const older = await insertFeed({ url: "https://o.example.com/rss", title: "旧播客" });
    await insertArticle(older, { guid: "o1", publishedAt: "2025-09-01T08:00:00.000Z", audio: true });
    const newer = await insertFeed({ url: "https://n.example.com/rss", title: "新播客" });
    await insertArticle(newer, { guid: "n1", publishedAt: "2025-11-01T08:00:00.000Z", audio: true });

    const items = (await (await apiFetch("/api/podcasts")).json()) as { feedId: number }[];
    expect(items.map((i) => i.feedId)).toEqual([newer, older]);

    await env.DB.exec("DELETE FROM article_states; DELETE FROM articles;");
    expect(await (await apiFetch("/api/podcasts")).json()).toEqual([]);
  });
});
