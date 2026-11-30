import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia, type Pinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleListItem, Feed } from "@readly/shared";
import { api } from "@/api/client";
import ArticleList from "@/components/ArticleList.vue";
import { useArticlesStore } from "@/stores/articles";
import { useFeedsStore } from "@/stores/feeds";

vi.mock("@/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/client")>();
  return { ...actual, api: vi.fn() };
});

const FEED: Feed = {
  id: 3,
  url: "https://a.example.com/rss",
  siteUrl: null,
  title: "示例源",
  description: null,
  iconUrl: null,
  author: null,
  isPodcast: false,
  audioProxy: false,
  categoryId: null,
  sortOrder: 0,
  lastFetchedAt: null,
  errorCount: 0,
  lastError: null,
  unreadCount: 1,
  createdAt: "2025-10-13T00:00:00.000Z",
};

const ARTICLE: ArticleListItem = {
  id: 7,
  feedId: 3,
  feedTitle: "示例源",
  feedIconUrl: null,
  title: "待读文章",
  url: null,
  author: null,
  publishedAt: "2025-10-13T08:00:00.000Z",
  excerpt: null,
  imageUrl: null,
  isRead: false,
  isStarred: false,
  isLater: false,
  hasFullText: false,
  audioUrl: null,
  audioType: null,
  audioDurationSec: null,
  episodeNumber: null,
  seasonNumber: null,
  audioProxy: false,
};

// jsdom 无 IntersectionObserver(ArticleList 挂载时使用)
class FakeIntersectionObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

let mounted: { app: App; container: HTMLElement } | null = null;

// 宏任务排空全部微任务链(点击 → markAllRead → load → 列表重载),再补两次 DOM 更新
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await nextTick();
}

async function mountList(pinia: Pinia): Promise<HTMLElement> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: { template: "<div />" } }],
  });
  await router.push("/");
  await router.isReady();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(ArticleList);
  app.use(pinia);
  app.use(router);
  app.mount(container);
  mounted = { app, container };
  await flush();
  return container;
}

function articleQueries(): Record<string, unknown>[] {
  return vi.mocked(api).mock.calls
    .filter(([path]) => path === "/api/articles")
    .map(([, opts]) => (opts?.query ?? {}) as Record<string, unknown>);
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation((path, opts) => {
    if (path === "/api/articles/mark-all-read" && opts?.method === "POST") return Promise.resolve({ updated: 1 });
    if (path === "/api/categories") return Promise.resolve([]);
    if (path === "/api/feeds") return Promise.resolve([FEED]);
    if (path === "/api/stats")
      return Promise.resolve({ unreadTotal: 1, starredTotal: 0, laterTotal: 0, perFeed: {}, perCategory: {} });
    if (path === "/api/articles") return Promise.resolve({ items: [ARTICLE], nextCursor: null });
    return Promise.resolve(null);
  });
});

afterEach(() => {
  mounted?.app.unmount();
  mounted?.container.remove();
  mounted = null;
  vi.unstubAllGlobals();
});

describe("ArticleList 顶部工具栏", () => {
  it("feed 过滤下点「全部标已读」:POST mark-all-read 携带 feed scope 并重载列表", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const feedsStore = useFeedsStore();
    await feedsStore.load(); // 工具栏范围文案需要 feed 标题
    const articles = useArticlesStore();
    await articles.setFilter("all", FEED.id, null);

    const container = await mountList(pinia);
    // 工具栏左侧显示当前范围(源标题)
    expect(container.textContent).toContain("示例源");
    // 范围文案被 truncate 截断时,title 提供完整范围
    const scopeSpan = container.querySelector<HTMLElement>(".sticky span.truncate")!;
    expect(scopeSpan).toBeTruthy();
    expect(scopeSpan.textContent?.trim()).toBe("示例源");
    expect(scopeSpan.title).toBe("示例源");
    const queriesBefore = articleQueries().length;

    const button = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "全部标已读");
    expect(button).toBeTruthy();
    button!.click();
    await flush();

    expect(api).toHaveBeenCalledWith("/api/articles/mark-all-read", {
      method: "POST",
      body: { scope: { type: "feed", id: 3 } },
    });
    // markAllRead 完成后列表按当前过滤重载
    const queries = articleQueries();
    expect(queries.length).toBe(queriesBefore + 1);
    expect(queries[queries.length - 1]!.feed_id).toBe(3);
  });

  it("▾ 时间档菜单:选「1 月以上」发精确体(含 olderThanDays:30)并关闭菜单、重载列表", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const feedsStore = useFeedsStore();
    await feedsStore.load();
    const articles = useArticlesStore();
    await articles.setFilter("all", FEED.id, null);
    const container = await mountList(pinia);

    const toggle = container.querySelector<HTMLButtonElement>("[data-mark-age-toggle]")!;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await flush();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const menu = container.querySelector("[data-mark-age-menu]");
    expect(menu).toBeTruthy();
    expect(menu!.querySelectorAll("[data-mark-age]")).toHaveLength(4);

    const queriesBefore = articleQueries().length;
    container.querySelector<HTMLButtonElement>('[data-mark-age="30"]')!.click();
    await flush();

    // 契约:精确请求体(scope + olderThanDays),不多不少
    expect(api).toHaveBeenCalledWith("/api/articles/mark-all-read", {
      method: "POST",
      body: { scope: { type: "feed", id: 3 }, olderThanDays: 30 },
    });
    expect(container.querySelector("[data-mark-age-menu]")).toBeNull(); // 选中即关
    const queries = articleQueries();
    expect(queries.length).toBe(queriesBefore + 1); // 列表重载
    expect(queries[queries.length - 1]!.feed_id).toBe(3);
  });

  it("▾ 菜单:点外关闭,且不发请求", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const articles = useArticlesStore();
    await articles.setFilter("all", null, null);
    const container = await mountList(pinia);

    container.querySelector<HTMLButtonElement>("[data-mark-age-toggle]")!.click();
    await flush();
    expect(container.querySelector("[data-mark-age-menu]")).not.toBeNull();

    document.body.click();
    await flush();
    expect(container.querySelector("[data-mark-age-menu]")).toBeNull();
    expect(api).not.toHaveBeenCalledWith("/api/articles/mark-all-read", expect.anything());
  });

  it("▾ 菜单:Esc 关闭", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const articles = useArticlesStore();
    await articles.setFilter("all", null, null);
    const container = await mountList(pinia);

    container.querySelector<HTMLButtonElement>("[data-mark-age-toggle]")!.click();
    await flush();
    expect(container.querySelector("[data-mark-age-menu]")).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(container.querySelector("[data-mark-age-menu]")).toBeNull();
  });

  it("日期分组头 sticky 偏移 top-9,钉在 36px 工具栏之下", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const articles = useArticlesStore();
    await articles.setFilter("all", null, null);
    const container = await mountList(pinia);

    const header = [...container.querySelectorAll(".sticky")].find((el) => el.textContent?.includes("更早"));
    expect(header).toBeTruthy();
    expect(header!.classList.contains("top-9")).toBe(true);
    expect(header!.classList.contains("top-0")).toBe(false);
  });

  it("「只看未读」开关写入偏好并重载列表", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const articles = useArticlesStore();
    await articles.setFilter("all", null, null);
    const container = await mountList(pinia);

    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("只看未读"));
    expect(btn).toBeTruthy();
    btn!.click();
    await flush();

    const last = vi.mocked(api).mock.calls.filter(([p]) => p === "/api/articles").at(-1)!;
    expect((last[1]!.query as Record<string, unknown>).unread).toBe(1);
    const { useSettingsStore } = await import("@/stores/settings");
    expect(useSettingsStore().prefs.unreadOnly).toBe(true);
  });

  it("重载失败时偏好保持且无未处理拒绝", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const articles = useArticlesStore();
    await articles.setFilter("all", null, null);
    const container = await mountList(pinia);

    // 挂载成功后列表重载失败
    vi.mocked(api).mockImplementation((path) => {
      if (path === "/api/articles") return Promise.reject(new Error("boom"));
      return Promise.resolve(null);
    });
    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("只看未读"))!;
    btn.click();
    await flush();

    const { useSettingsStore } = await import("@/stores/settings");
    expect(useSettingsStore().prefs.unreadOnly).toBe(true);
  });

  it("点 [data-layout-toggle] 在列表/卡片间切换偏好,行与文案即时更新(无需重载)", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const articles = useArticlesStore();
    await articles.setFilter("all", null, null);
    const container = await mountList(pinia);

    const { useSettingsStore } = await import("@/stores/settings");
    const settings = useSettingsStore();
    expect(settings.prefs.articleLayout).toBe("card");

    const toggle = container.querySelector<HTMLButtonElement>("[data-layout-toggle]");
    expect(toggle).toBeTruthy();
    expect(toggle!.textContent?.trim()).toBe("列表");
    expect(toggle!.title).toBe("切换为列表布局");
    expect(toggle!.getAttribute("aria-pressed")).toBeNull(); // 裁决:文案为「目标动作」,与 aria-pressed「当前状态」语义冲突,不设该属性
    expect(container.querySelector("[data-article-row]")!.getAttribute("data-layout")).toBe("card");

    toggle!.click();
    await flush();
    expect(settings.prefs.articleLayout).toBe("list");
    expect(toggle!.textContent?.trim()).toBe("卡片");
    expect(toggle!.title).toBe("切换为卡片布局");
    expect(toggle!.getAttribute("aria-pressed")).toBeNull(); // 同上(布局切换后仍不设)
    // 纯展示切换:不重载列表,行内 data-layout 立即更新
    expect(container.querySelector("[data-article-row]")!.getAttribute("data-layout")).toBe("list");

    toggle!.click();
    await flush();
    expect(settings.prefs.articleLayout).toBe("card");
    expect(toggle!.textContent?.trim()).toBe("列表");
    expect(toggle!.title).toBe("切换为列表布局");
    expect(toggle!.getAttribute("aria-pressed")).toBeNull(); // 双向:回到卡片布局仍不设
    expect(container.querySelector("[data-article-row]")!.getAttribute("data-layout")).toBe("card");
  });

  it("范围文案默认「全部文章」且带 title(未筛选时)", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const articles = useArticlesStore();
    await articles.setFilter("all", null, null);
    const container = await mountList(pinia);

    const scopeSpan = container.querySelector<HTMLElement>(".sticky span.truncate")!;
    expect(scopeSpan).toBeTruthy();
    expect(scopeSpan.textContent?.trim()).toBe("全部文章");
    expect(scopeSpan.title).toBe("全部文章");
  });
});
