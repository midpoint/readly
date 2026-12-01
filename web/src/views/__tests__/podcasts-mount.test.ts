import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia, type Pinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleDetail, ArticleListItem, PodcastSummary } from "@readly/shared";
import { api } from "@/api/client";
import Podcasts from "@/views/Podcasts.vue";
import { usePlayerStore } from "@/stores/player";

vi.mock("@/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/client")>();
  return { ...actual, api: vi.fn() };
});

const STUB = { template: "<div />" };

let mounted: { app: App; container: HTMLElement } | null = null;
let pinia: Pinia;
let router: Router;

function show(feedId: number, over: Partial<PodcastSummary> = {}): PodcastSummary {
  return {
    feedId,
    title: `节目 ${feedId}`,
    author: "主播",
    description: null,
    siteUrl: null,
    coverUrl: null,
    audioProxy: false,
    episodeCount: 2,
    unreadCount: 1,
    latestPublishedAt: "2025-10-12T08:00:00.000Z",
    ...over,
  };
}

function episode(id: number, feedId: number, over: Partial<ArticleListItem> = {}): ArticleListItem {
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
    ...over,
  };
}

function detail(id: number): ArticleDetail {
  return {
    ...episode(id, 1),
    content: null,
    contentFull: null,
    aiSummary: null,
    aiTranslation: null,
    extractedAt: null,
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await nextTick();
}

async function mount(): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(Podcasts);
  app.use(pinia);
  app.use(router);
  app.mount(container);
  mounted = { app, container };
  await flush();
  return container;
}

function mockApi(shows: PodcastSummary[], pages: Record<number, { items: ArticleListItem[]; nextCursor: string | null }>): void {
  vi.mocked(api).mockImplementation((path, opts) => {
    if (path === "/api/podcasts") return Promise.resolve(shows);
    if (path === "/api/articles") {
      const feedId = Number((opts?.query as Record<string, unknown>).feed_id);
      return Promise.resolve(pages[feedId] ?? { items: [], nextCursor: null });
    }
    if (path.startsWith("/api/articles/")) return Promise.resolve(detail(Number(path.split("/").pop())));
    return Promise.resolve(null);
  });
}

beforeEach(async () => {
  pinia = createPinia();
  setActivePinia(pinia);
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "inbox", component: STUB },
      { path: "/add", name: "add", component: STUB },
      { path: "/podcasts", name: "podcasts", component: STUB },
    ],
  });
  await router.push("/podcasts");
  await router.isReady();
  vi.mocked(api).mockReset();
});

afterEach(() => {
  mounted?.app.unmount();
  mounted?.container.remove();
  mounted = null;
  vi.restoreAllMocks();
});

describe("Podcasts 页面", () => {
  it("加载节目并默认选中第一个,展示单集与元数据", async () => {
    mockApi([show(1, { audioProxy: true }), show(2)], {
      1: { items: [episode(11, 1), episode(10, 1)], nextCursor: null },
    });
    const container = await mount();

    const buttons = [...container.querySelectorAll<HTMLElement>("[data-show-id]")];
    expect(buttons.map((b) => b.getAttribute("data-show-id"))).toEqual(["1", "2"]);
    expect(container.querySelector("[data-show-list]")!.textContent).toContain("主播 · 2 集");
    expect(container.textContent).toContain("音频代理");
    expect(container.querySelectorAll("[data-podcast-episode]")).toHaveLength(2);
    expect(container.textContent).toContain("单集 11");
    expect(api).toHaveBeenCalledWith("/api/articles", {
      query: { feed_id: 1, audio: 1, limit: 30, cursor: undefined },
    });
  });

  it("切换节目重新拉取;打开单集跳转阅读器并携带 feed/a 参数", async () => {
    mockApi([show(1), show(2)], {
      1: { items: [episode(11, 1)], nextCursor: null },
      2: { items: [episode(21, 2)], nextCursor: null },
    });
    const container = await mount();
    container.querySelector<HTMLElement>("[data-show-id='2']")!.click();
    await flush();
    expect(api).toHaveBeenCalledWith("/api/articles", {
      query: { feed_id: 2, audio: 1, limit: 30, cursor: undefined },
    });
    expect(container.textContent).toContain("单集 21");

    container.querySelector<HTMLElement>("[data-episode-open]")!.click();
    await flush();
    expect(router.currentRoute.value.path).toBe("/");
    expect(router.currentRoute.value.query).toEqual({ feed: "2", a: "21" });
  });

  it("播放按钮首次调用 play,同一单集再次点击调用 toggle", async () => {
    mockApi([show(1)], { 1: { items: [episode(11, 1)], nextCursor: null } });
    const player = usePlayerStore();
    const container = await mount();
    const play = vi.spyOn(player, "play").mockResolvedValue(undefined);
    const toggle = vi.spyOn(player, "toggle").mockImplementation(() => undefined);

    container.querySelector<HTMLButtonElement>("[data-episode-play]")!.click();
    await flush();
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }));

    player.current = {
      articleId: 11,
      feedId: 1,
      title: "单集 11",
      feedTitle: "节目 1",
      coverUrl: null,
      audioUrl: "https://cdn.example.com/11.mp3",
      audioDurationSec: 100,
      audioProxy: false,
    };
    player.playing = true;
    await nextTick();
    container.querySelector<HTMLButtonElement>("[data-episode-play]")!.click();
    expect(toggle).toHaveBeenCalled();
  });

  it("正在播放当前节目的单集时出现页内播放卡片;切到其它节目后消失", async () => {
    mockApi([show(1), show(2)], {
      1: { items: [episode(11, 1)], nextCursor: null },
      2: { items: [episode(21, 2)], nextCursor: null },
    });
    const player = usePlayerStore();
    const container = await mount();
    expect(container.querySelector("[data-podcast-player]")).toBeNull();

    player.current = {
      articleId: 11,
      feedId: 1,
      title: "单集 11",
      feedTitle: "节目 1",
      coverUrl: null,
      audioUrl: "https://cdn.example.com/11.mp3",
      audioDurationSec: 100,
      audioProxy: false,
    };
    await nextTick();
    const card = container.querySelector("[data-podcast-player]");
    expect(card).not.toBeNull();
    expect(card!.querySelector("[data-episode-card]")).not.toBeNull();
    expect(card!.textContent).toContain("第 11 集");

    container.querySelector<HTMLElement>("[data-show-id='2']")!.click();
    await flush();
    expect(container.querySelector("[data-podcast-player]")).toBeNull(); // 不属于当前节目
  });

  it("继续收听卡片展示最近播放,点击后取详情再播放", async () => {
    mockApi([show(1)], { 1: { items: [episode(11, 1)], nextCursor: null } });
    const player = usePlayerStore();
    player.lastPlayed = {
      articleId: 11,
      title: "单集 11",
      feedTitle: "节目 1",
      coverUrl: null,
      position: 20,
      duration: 100,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const container = await mount();
    const play = vi.spyOn(player, "play").mockResolvedValue(undefined);

    const card = container.querySelector("[data-continue-listening]")!;
    expect(card.textContent).toContain("继续收听");
    expect(card.textContent).toContain("单集 11");
    card.querySelector<HTMLButtonElement>("[data-continue-play]")!.click();
    await flush();
    expect(api).toHaveBeenCalledWith("/api/articles/11");
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }));
  });

  it("无节目时展示空状态并可跳到添加页", async () => {
    mockApi([], {});
    const container = await mount();
    expect(container.textContent).toContain("还没有播客节目");
    const add = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "添加订阅")!;
    add.click();
    await flush();
    expect(router.currentRoute.value.path).toBe("/add");
  });

  it("还有下一页时展示加载更多,点击后追加单集", async () => {
    vi.mocked(api).mockImplementation((path, opts) => {
      if (path === "/api/podcasts") return Promise.resolve([show(1)]);
      if (path === "/api/articles") {
        const cursor = (opts?.query as Record<string, unknown>).cursor;
        return Promise.resolve(
          cursor === "c1"
            ? { items: [episode(9, 1)], nextCursor: null }
            : { items: [episode(11, 1), episode(10, 1)], nextCursor: "c1" }
        );
      }
      return Promise.resolve(null);
    });
    const container = await mount();
    expect(container.querySelectorAll("[data-podcast-episode]")).toHaveLength(2);

    const more = container.querySelector<HTMLButtonElement>("[data-podcasts-load-more]")!;
    more.click();
    await flush();
    expect(container.querySelectorAll("[data-podcast-episode]")).toHaveLength(3);
    expect(container.textContent).toContain("单集 9");
    expect(container.querySelector("[data-podcasts-load-more]")).toBeNull();
  });
});