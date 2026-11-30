import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia, type Pinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleDetail } from "@readly/shared";
import EpisodeCard from "@/components/EpisodeCard.vue";
import { usePlayerStore, type PlayerEpisode } from "@/stores/player";

let mounted: { app: App; container: HTMLElement } | null = null;

function detail(over: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 7,
    feedId: 1,
    feedTitle: "示例节目",
    feedIconUrl: "https://img.example.com/show.png",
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
    audioDurationSec: 3723,
    episodeNumber: 3,
    seasonNumber: 2,
    audioProxy: false,
    content: null,
    contentFull: null,
    aiSummary: null,
    aiTranslation: null,
    extractedAt: null,
    ...over,
  };
}

function episode(): PlayerEpisode {
  return {
    articleId: 7,
    feedId: 1,
    title: "第七集",
    feedTitle: "示例节目",
    coverUrl: null,
    audioUrl: "https://cdn.example.com/7.mp3",
    audioDurationSec: 3723,
    audioProxy: false,
  };
}

let pinia: Pinia;

function mount(article: ArticleDetail): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(EpisodeCard, { article });
  app.use(pinia);
  app.mount(container);
  mounted = { app, container };
  return container;
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  mounted?.app.unmount();
  mounted?.container.remove();
  mounted = null;
  vi.restoreAllMocks();
});

describe("EpisodeCard", () => {
  it("展示季/集标签与总时长", async () => {
    const container = mount(detail());
    await nextTick();
    const card = container.querySelector("[data-episode-card]");
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("第 2 季 · 第 3 集");
    expect(card!.textContent).toContain("1:02:03");
    expect(card!.querySelector("img")?.getAttribute("src")).toBe("https://img.example.com/show.png");
  });

  it("无季/集号时不显示标签;无封面不渲染 img", async () => {
    const container = mount(detail({ seasonNumber: null, episodeNumber: null, imageUrl: null, feedIconUrl: null }));
    await nextTick();
    const card = container.querySelector("[data-episode-card]")!;
    expect(card.textContent).not.toContain("季");
    expect(card.querySelector("img")).toBeNull();
  });

  it("未播放时点击调用 play;正在播放的同一集调用 toggle", async () => {
    const player = usePlayerStore();
    const article = detail();
    const container = mount(article);
    await nextTick();

    const playSpy = vi.spyOn(player, "play").mockResolvedValue(undefined);
    const toggleSpy = vi.spyOn(player, "toggle").mockImplementation(() => undefined);

    container.querySelector<HTMLButtonElement>("[data-episode-toggle]")!.click();
    expect(playSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
    expect(toggleSpy).not.toHaveBeenCalled();

    player.current = episode();
    player.playing = true;
    await nextTick();
    const btn = container.querySelector<HTMLButtonElement>("[data-episode-toggle]")!;
    expect(btn.textContent?.trim()).toBe("暂停");
    btn.click();
    expect(toggleSpy).toHaveBeenCalled();
  });

  it("当前单集展示已听时长与进度条;错误仅对当前单集展示", async () => {
    const player = usePlayerStore();
    player.current = episode();
    player.position = 60;
    player.duration = 120;
    player.error = "直连失败";
    const container = mount(detail({ audioDurationSec: 120 }));
    await nextTick();

    const card = container.querySelector("[data-episode-card]")!;
    expect(card.textContent).toContain("已听 1:00");
    expect(card.textContent).toContain("直连失败");
    const bar = card.querySelector<HTMLElement>("div.h-full")!;
    expect(bar.style.width).toBe("50%");
  });

  it("非当前单集不展示播放器错误", async () => {
    const player = usePlayerStore();
    player.current = { ...episode(), articleId: 99 };
    player.error = "别的单集错误";
    const container = mount(detail());
    await nextTick();
    expect(container.querySelector("[data-episode-card]")!.textContent).not.toContain("别的单集错误");
  });
});