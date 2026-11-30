import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia, type Pinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleDetail } from "@readly/shared";
import GlobalPlayer from "@/components/GlobalPlayer.vue";
import { usePlayerStore, type PlayerEpisode } from "@/stores/player";
import { useReaderStore } from "@/stores/reader";

const STUB = { template: "<div />" };

let mounted: { app: App; container: HTMLElement } | null = null;
let pinia: Pinia;
let router: Router;

function episode(over: Partial<PlayerEpisode> = {}): PlayerEpisode {
  return {
    articleId: 7,
    feedId: 1,
    title: "第七集",
    feedTitle: "示例节目",
    coverUrl: "https://img.example.com/cover.png",
    audioUrl: "https://cdn.example.com/7.mp3",
    audioDurationSec: 120,
    audioProxy: false,
    ...over,
  };
}

function article(): ArticleDetail {
  return {
    id: 7,
    feedId: 1,
    feedTitle: "示例节目",
    feedIconUrl: null,
    title: "第七集",
    url: null,
    author: null,
    publishedAt: "2025-10-12T08:00:00.000Z",
    excerpt: null,
    imageUrl: null,
    isRead: false,
    isStarred: false,
    isLater: false,
    hasFullText: false,
    audioUrl: "https://cdn.example.com/7.mp3",
    audioType: "audio/mpeg",
    audioDurationSec: 120,
    episodeNumber: null,
    seasonNumber: null,
    audioProxy: false,
    content: null,
    contentFull: null,
    aiSummary: null,
    aiTranslation: null,
    extractedAt: null,
  };
}

async function mount(path = "/"): Promise<HTMLElement> {
  await router.push(path);
  await router.isReady();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(GlobalPlayer);
  app.use(pinia);
  app.use(router);
  app.mount(container);
  mounted = { app, container };
  await nextTick();
  return container;
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "inbox", component: STUB },
      { path: "/podcasts", name: "podcasts", component: STUB },
    ],
  });
});

afterEach(() => {
  mounted?.app.unmount();
  mounted?.container.remove();
  mounted = null;
  vi.restoreAllMocks();
});

describe("GlobalPlayer", () => {
  it("无当前单集时不渲染", async () => {
    const container = await mount();
    expect(container.querySelector("[data-global-player]")).toBeNull();
  });

  it("展示封面/标题/节目与时间,操作按钮调用 store", async () => {
    const player = usePlayerStore();
    const container = await mount();
    player.current = episode();
    player.position = 30;
    player.duration = 120;
    await nextTick();

    const bar = container.querySelector("[data-global-player]")!;
    expect(bar.textContent).toContain("第七集");
    expect(bar.textContent).toContain("示例节目");
    expect(bar.textContent).toContain("0:30");
    expect(bar.textContent).toContain("2:00");
    expect(bar.querySelector("img")?.getAttribute("src")).toBe("https://img.example.com/cover.png");

    const toggle = vi.spyOn(player, "toggle").mockImplementation(() => undefined);
    const skip = vi.spyOn(player, "skip").mockImplementation(() => undefined);
    const seek = vi.spyOn(player, "seek").mockImplementation(() => undefined);
    const setRate = vi.spyOn(player, "setRate").mockImplementation(() => undefined);
    const close = vi.spyOn(player, "close").mockImplementation(() => undefined);

    bar.querySelector<HTMLButtonElement>("[data-player-toggle]")!.click();
    expect(toggle).toHaveBeenCalled();
    bar.querySelector<HTMLButtonElement>("[data-player-skip-back]")!.click();
    expect(skip).toHaveBeenCalledWith(-15);
    bar.querySelector<HTMLButtonElement>("[data-player-skip-forward]")!.click();
    expect(skip).toHaveBeenCalledWith(30);

    const range = bar.querySelector<HTMLInputElement>("[data-player-seek]")!;
    range.value = "45";
    range.dispatchEvent(new Event("input"));
    expect(seek).toHaveBeenCalledWith(45);

    const rate = bar.querySelector<HTMLSelectElement>("[data-player-rate]")!;
    rate.value = "1.5";
    rate.dispatchEvent(new Event("change"));
    expect(setRate).toHaveBeenCalledWith(1.5);

    bar.querySelector<HTMLButtonElement>("[data-player-close]")!.click();
    expect(close).toHaveBeenCalled();
  });

  it("播放中按钮显示暂停;加载中显示省略号", async () => {
    const player = usePlayerStore();
    const container = await mount();
    player.current = episode();
    player.playing = true;
    await nextTick();
    expect(container.querySelector("[data-player-toggle]")!.textContent?.trim()).toBe("❚❚");

    player.playing = false;
    player.loading = true;
    await nextTick();
    expect(container.querySelector("[data-player-toggle]")!.textContent?.trim()).toBe("…");
  });

  it("错误信息与「用代理重试」仅在可建议代理时出现", async () => {
    const player = usePlayerStore();
    const container = await mount();
    player.current = episode();
    player.error = "音频直连失败";
    player.canSuggestProxy = true;
    await nextTick();

    const bar = container.querySelector("[data-global-player]")!;
    expect(bar.querySelector("[data-player-error]")!.textContent).toContain("音频直连失败");
    const retry = vi.spyOn(player, "retryWithProxy").mockResolvedValue(undefined);
    bar.querySelector<HTMLButtonElement>("[data-player-retry-proxy]")!.click();
    expect(retry).toHaveBeenCalled();

    player.canSuggestProxy = false;
    await nextTick();
    expect(bar.querySelector("[data-player-retry-proxy]")).toBeNull();
  });

  it("阅读器未打开文章时在移动端为底部导航抬高", async () => {
    const player = usePlayerStore();
    const reader = useReaderStore();
    const container = await mount("/");
    player.current = episode();
    await nextTick();
    const bar = container.querySelector<HTMLElement>("[data-global-player]")!;
    expect(bar.className).toContain("bottom-11");

    reader.article = article();
    await nextTick();
    expect(bar.className).toContain("bottom-0");
    expect(bar.className).not.toContain("bottom-11");
  });

  it("非阅读器路由不使用移动端抬高", async () => {
    const player = usePlayerStore();
    const container = await mount("/podcasts");
    player.current = episode();
    await nextTick();
    const bar = container.querySelector<HTMLElement>("[data-global-player]")!;
    expect(bar.className).toContain("bottom-0");
    expect(bar.className).not.toContain("bottom-11");
  });
});