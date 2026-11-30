import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleListItem, PodcastSummary } from "@readly/shared";
import { api } from "@/api/client";
import { usePodcastsStore } from "@/stores/podcasts";

vi.mock("@/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/client")>();
  return { ...actual, api: vi.fn() };
});

function show(feedId: number): PodcastSummary {
  return {
    feedId,
    title: `节目 ${feedId}`,
    author: null,
    description: null,
    siteUrl: null,
    coverUrl: null,
    audioProxy: false,
    episodeCount: 2,
    unreadCount: 1,
    latestPublishedAt: "2025-10-12T08:00:00.000Z",
  };
}

function episode(id: number, feedId = 1): ArticleListItem {
  return {
    id,
    feedId,
    feedTitle: `节目 ${feedId}`,
    feedIconUrl: null,
    title: `单集 ${id}`,
    url: null,
    author: null,
    publishedAt: "2025-10-12T08:00:00.000Z",
    excerpt: null,
    imageUrl: null,
    isRead: false,
    isStarred: false,
    isLater: false,
    hasFullText: false,
    audioUrl: `https://cdn.example.com/${id}.mp3`,
    audioType: "audio/mpeg",
    audioDurationSec: 100,
    episodeNumber: id,
    seasonNumber: null,
    audioProxy: false,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.mocked(api).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("podcasts store", () => {
  it("loadShows 拉取节目;已选节目消失时清空选择与单集", async () => {
    vi.mocked(api).mockResolvedValueOnce([show(1), show(2)]);
    const store = usePodcastsStore();
    await store.loadShows();
    expect(store.shows.map((s) => s.feedId)).toEqual([1, 2]);

    store.selectedFeedId = 2;
    store.episodes = [episode(9)];
    vi.mocked(api).mockResolvedValueOnce([show(1)]);
    await store.loadShows();
    expect(store.selectedFeedId).toBeNull();
    expect(store.episodes).toEqual([]);
  });

  it("selectShow 按 feed_id + audio=1 拉取首屏并记录游标", async () => {
    vi.mocked(api).mockResolvedValueOnce([show(1)]);
    vi.mocked(api).mockResolvedValueOnce({ items: [episode(2), episode(1)], nextCursor: "c1" });
    const store = usePodcastsStore();
    await store.loadShows();
    await store.selectShow(1);

    expect(api).toHaveBeenLastCalledWith("/api/articles", {
      query: { feed_id: 1, audio: 1, limit: 30, cursor: undefined },
    });
    expect(store.episodes.map((e) => e.id)).toEqual([2, 1]);
    expect(store.hasMore).toBe(true);
    expect(store.selectedShow?.feedId).toBe(1);

    // 同一节目已有单集:不重复请求
    const calls = vi.mocked(api).mock.calls.length;
    await store.selectShow(1);
    expect(vi.mocked(api).mock.calls.length).toBe(calls);
  });

  it("loadMore 带游标追加并去重;无更多时不请求", async () => {
    vi.mocked(api).mockResolvedValueOnce([show(1)]);
    vi.mocked(api).mockResolvedValueOnce({ items: [episode(3), episode(2)], nextCursor: "c1" });
    const store = usePodcastsStore();
    await store.loadShows();
    await store.selectShow(1);

    vi.mocked(api).mockResolvedValueOnce({ items: [episode(2), episode(1)], nextCursor: null });
    await store.loadMore();
    expect(api).toHaveBeenLastCalledWith("/api/articles", {
      query: { feed_id: 1, audio: 1, limit: 30, cursor: "c1" },
    });
    expect(store.episodes.map((e) => e.id)).toEqual([3, 2, 1]);
    expect(store.hasMore).toBe(false);

    const calls = vi.mocked(api).mock.calls.length;
    await store.loadMore();
    expect(vi.mocked(api).mock.calls.length).toBe(calls);
  });

  it("loadMore 在未选择节目或无更多时均不请求;selectShow 才发首屏请求", async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], nextCursor: null });
    const store = usePodcastsStore();
    await store.loadMore();
    expect(api).not.toHaveBeenCalled();
    await store.selectShow(1);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("setState 复用文章 store 并就地同步单集字段", async () => {
    vi.useFakeTimers();
    vi.mocked(api).mockImplementation((path, opts) => {
      if (path === "/api/articles/1" && opts?.method === "PATCH") {
        return Promise.resolve({ isRead: true, isStarred: false, isLater: false });
      }
      return Promise.resolve({});
    });
    const store = usePodcastsStore();
    store.episodes = [episode(1), episode(2)];
    await store.setState(1, { isRead: true });
    expect(api).toHaveBeenCalledWith("/api/articles/1", { method: "PATCH", body: { is_read: true } });
    expect(store.episodes.find((e) => e.id === 1)!.isRead).toBe(true);
    expect(store.episodes.find((e) => e.id === 2)!.isRead).toBe(false);
  });

  it("reset 清空全部状态", async () => {
    const store = usePodcastsStore();
    store.shows = [show(1)];
    store.selectedFeedId = 1;
    store.episodes = [episode(1)];
    store.hasMore = true;
    store.reset();
    expect(store.shows).toEqual([]);
    expect(store.selectedFeedId).toBeNull();
    expect(store.episodes).toEqual([]);
    expect(store.hasMore).toBe(false);
  });
});