import { setActivePinia, createPinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleDetail, ArticleListItem } from "@readly/shared";
import { api, ApiError } from "@/api/client";
import { usePlayerStore } from "@/stores/player";
import { getProgress, saveProgress } from "@/modules/audio-progress";

vi.mock("@/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/client")>();
  return { ...actual, api: vi.fn() };
});

class FakeAudio extends EventTarget {
  src = "";
  preload = "";
  paused = true;
  currentTime = 0;
  duration = Number.NaN;
  playbackRate = 1;
  error: { code: number } | null = null;
  loadCalls = 0;
  playCalls = 0;
  failPlay: Error | null = null;

  play = vi.fn(async () => {
    this.playCalls++;
    if (this.failPlay) {
      const err = this.failPlay;
      this.failPlay = null;
      throw err;
    }
    this.paused = false;
    this.dispatchEvent(new Event("play"));
  });

  pause = vi.fn(() => {
    if (!this.paused) {
      this.paused = true;
      this.dispatchEvent(new Event("pause"));
    }
  });

  load = vi.fn(() => {
    this.loadCalls++;
  });

  removeAttribute = vi.fn((name: string) => {
    if (name === "src") this.src = "";
  });

  fire(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

const fake = new FakeAudio();
const setActionHandler = vi.fn();
const setPositionState = vi.fn();

// store 以 `new Audio()` 创建播放元素:构造函数返回同一个 fake 实例,便于逐用例复位与断言
// eslint-disable-next-line @typescript-eslint/no-explicit-any
Object.defineProperty(globalThis, "Audio", { configurable: true, writable: true, value: function Audio() { return fake as any; } });
Object.defineProperty(globalThis, "MediaMetadata", {
  configurable: true,
  writable: true,
  value: class { constructor(public init: Record<string, unknown>) {} },
});
Object.defineProperty(navigator, "mediaSession", {
  configurable: true,
  value: { metadata: null, setActionHandler, setPositionState },
});

const pinia = createPinia();
setActivePinia(pinia);
const player = usePlayerStore();

const EMPTY_STATS = { unreadTotal: 0, starredTotal: 0, laterTotal: 0, perFeed: {}, perCategory: {} };

function item(over: Partial<ArticleListItem> & { id: number }): ArticleListItem {
  return {
    feedId: 1,
    feedTitle: "节目",
    feedIconUrl: "https://img.example.com/show.png",
    title: `单集 ${over.id}`,
    url: null,
    author: null,
    publishedAt: "2025-10-12T08:00:00.000Z",
    excerpt: null,
    imageUrl: null,
    isRead: false,
    isStarred: false,
    isLater: false,
    hasFullText: false,
    audioUrl: `https://cdn.example.com/${over.id}.mp3`,
    audioType: "audio/mpeg",
    audioDurationSec: 100,
    episodeNumber: null,
    seasonNumber: null,
    audioProxy: false,
    ...over,
  };
}

function feed(id: number) {
  return {
    id,
    url: "https://pod.example.com/rss",
    siteUrl: null,
    title: "节目",
    description: null,
    iconUrl: null,
    author: null,
    isPodcast: true,
    audioProxy: true,
    categoryId: null,
    sortOrder: 0,
    lastFetchedAt: null,
    errorCount: 0,
    lastError: null,
    unreadCount: 0,
    createdAt: "2025-10-12T00:00:00.000Z",
  };
}

function defaultApi(): void {
  vi.mocked(api).mockImplementation((path, opts) => {
    if (path === "/api/articles/1/audio-url") return Promise.resolve({ url: "/api/articles/1/audio?expires=1&signature=ab", expiresAt: "" });
    if (path === "/api/articles/2/audio-url") return Promise.resolve({ url: "/api/articles/2/audio?expires=1&signature=cd", expiresAt: "" });
    if (/^\/api\/feeds\/\d+$/.test(path) && opts?.method === "PATCH") return Promise.resolve(feed(1));
    if (path === "/api/categories") return Promise.resolve([]);
    if (path === "/api/feeds") return Promise.resolve([]);
    if (path === "/api/stats") return Promise.resolve(EMPTY_STATS);
    return Promise.resolve({});
  });
}

function resetFake(): void {
  fake.src = "";
  fake.paused = true;
  fake.currentTime = 0;
  fake.duration = Number.NaN;
  fake.playbackRate = 1;
  fake.error = null;
  fake.loadCalls = 0;
  fake.playCalls = 0;
  fake.failPlay = null;
  fake.play.mockClear();
  fake.pause.mockClear();
  fake.load.mockClear();
  fake.removeAttribute.mockClear();
}

beforeEach(() => {
  player.close();
  localStorage.clear();
  resetFake();
  // Media Session 处理器只在首次创建播放元素时注册一次(模块级 sessionWired),清理会造成后续用例不可见
  vi.mocked(api).mockReset();
  defaultApi();
  player.lastPlayed = null;
  player.setRate(1);
});


describe("player store 播放源", () => {
  it("直连播放不请求签名地址,应用倍速并进入播放态", async () => {
    await player.play(item({ id: 1 }));
    expect(fake.src).toBe("https://cdn.example.com/1.mp3");
    expect(api).not.toHaveBeenCalled();
    expect(player.current?.articleId).toBe(1);
    expect(player.playing).toBe(true);
    expect(player.loading).toBe(false);
    expect(fake.playbackRate).toBe(1);
    expect(fake.loadCalls).toBe(1);
  });

  it("启用代理时先取签名地址再播放;切集不重复请求同一集", async () => {
    const src = item({ id: 2, audioProxy: true });
    await player.play(src);
    expect(api).toHaveBeenCalledWith("/api/articles/2/audio-url");
    expect(fake.src).toBe("/api/articles/2/audio?expires=1&signature=cd");

    const before = vi.mocked(api).mock.calls.length;
    await player.play(src); // 同一单集续播
    expect(vi.mocked(api).mock.calls.length).toBe(before);
    expect(fake.loadCalls).toBe(1);
  });

  it("签名接口报错时展示服务端消息,不提示代理", async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError("proxy_disabled", "该订阅源未启用音频代理", 409));
    await player.play(item({ id: 3, audioProxy: true }));
    expect(player.error).toBe("该订阅源未启用音频代理");
    expect(player.canSuggestProxy).toBe(false);
    expect(player.playing).toBe(false);
  });

  it("直连播放失败可一键开启代理并重新播放", async () => {
    fake.failPlay = new Error("boom");
    await player.play(item({ id: 1 }));
    expect(player.error).toBe("boom");
    expect(player.canSuggestProxy).toBe(true);

    await player.retryWithProxy();
    expect(api).toHaveBeenCalledWith("/api/feeds/1", { method: "PATCH", body: { audioProxy: true } });
    expect(api).toHaveBeenCalledWith("/api/articles/1/audio-url");
    expect(fake.src).toBe("/api/articles/1/audio?expires=1&signature=ab");
    expect(player.playing).toBe(true);
  });

  it("音频元素报 MEDIA_ERR_SRC_NOT_SUPPORTED:直连提示代理,代理源不提示", async () => {
    await player.play(item({ id: 1 }));
    fake.error = { code: 4 };
    fake.fire("error");
    expect(player.error).toContain("启用音频代理");
    expect(player.canSuggestProxy).toBe(true);

    await player.play(item({ id: 2, audioProxy: true }));
    fake.error = { code: 4 };
    fake.fire("error");
    expect(player.error).toContain("代理播放失败");
    expect(player.canSuggestProxy).toBe(false);
  });

  it("加载元数据后恢复未听完的进度;已完成则从头", async () => {
    saveProgress(1, { position: 42, duration: 100, completed: false });
    await player.play(item({ id: 1 }));
    fake.duration = 100;
    fake.fire("loadedmetadata");
    expect(fake.currentTime).toBe(42);
    expect(player.position).toBe(42);

    player.close();
    resetFake();
    saveProgress(2, { position: 42, duration: 100, completed: true });
    await player.play(item({ id: 2 }));
    fake.duration = 100;
    fake.fire("loadedmetadata");
    expect(fake.currentTime).toBe(0);
  });

  it("切集前保存上一集进度", async () => {
    await player.play(item({ id: 1 }));
    fake.duration = 100;
    fake.fire("loadedmetadata");
    fake.currentTime = 30;
    await player.play(item({ id: 2 }));
    expect(getProgress(1)?.position).toBe(30);
  });
});

describe("player store 控制", () => {
  it("toggle 在暂停/播放间切换;seek/skip 受时长钳制", async () => {
    await player.play(item({ id: 1 }));
    fake.duration = 100;
    fake.fire("loadedmetadata");

    player.toggle();
    expect(fake.paused).toBe(true);
    expect(player.playing).toBe(false);
    player.toggle();
    await Promise.resolve();
    expect(fake.paused).toBe(false);
    expect(player.playing).toBe(true);

    player.seek(150);
    expect(fake.currentTime).toBe(100);
    player.seek(-10);
    expect(fake.currentTime).toBe(0);
    fake.currentTime = 50;
    player.skip(30);
    expect(fake.currentTime).toBe(80);
    player.skip(-15);
    expect(fake.currentTime).toBe(65);
  });

  it("setRate 钳制到 0.5–3 并持久化,关闭后清空当前单集", async () => {
    player.setRate(9);
    expect(player.playbackRate).toBe(3);
    expect(fake.playbackRate).toBe(3);
    expect(JSON.parse(localStorage.getItem("readly:player:v1")!)).toMatchObject({ playbackRate: 3 });

    await player.play(item({ id: 1 }));
    player.close();
    expect(player.current).toBeNull();
    expect(player.playing).toBe(false);
    expect(fake.src).toBe("");
    expect(fake.loadCalls).toBe(2); // 首播一次 + close 重置一次
  });

  it("Media Session:元数据、动作处理器与位置状态", async () => {
    await player.play(item({ id: 1 }));
    expect(setActionHandler).toHaveBeenCalledWith("play", expect.any(Function));
    expect(setActionHandler).toHaveBeenCalledWith("pause", expect.any(Function));
    expect(setActionHandler).toHaveBeenCalledWith("seekto", expect.any(Function));
    const ms = navigator.mediaSession as unknown as { metadata: { init: Record<string, unknown> } };
    expect(ms.metadata.init).toMatchObject({ title: "单集 1", artist: "节目", album: "节目" });

    fake.duration = 100;
    fake.fire("loadedmetadata");
    fake.currentTime = 10;
    fake.fire("timeupdate");
    expect(setPositionState).toHaveBeenCalledWith({ duration: 100, playbackRate: 1, position: 10 });
  });

  it("restore 只加载最近单集不自动播放;无令牌时跳过", async () => {
    localStorage.setItem(
      "readly:player:v1",
      JSON.stringify({
        playbackRate: 1.5,
        lastPlayed: { articleId: 9, title: "最近", feedTitle: "节目", coverUrl: null, position: 0, duration: 100, updatedAt: "2026-01-01T00:00:00.000Z" },
      })
    );
    saveProgress(9, { position: 20, duration: 100, completed: false });
    const detail: ArticleDetail = {
      ...item({ id: 9 }),
      content: null,
      contentFull: null,
      aiSummary: null,
      aiTranslation: null,
      extractedAt: null,
    };
    vi.mocked(api).mockResolvedValueOnce(detail);

    await player.restore(); // 无 readly_token:不请求
    expect(api).not.toHaveBeenCalled();
    expect(player.playbackRate).toBe(1.5);

    localStorage.setItem("readly_token", "t");
    await player.restore();
    expect(api).toHaveBeenCalledWith("/api/articles/9");
    expect(player.current?.articleId).toBe(9);
    expect(player.position).toBe(20);
    expect(fake.playCalls).toBe(0);
  });
});
