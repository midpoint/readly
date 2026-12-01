// @vitest-environment jsdom
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { DEFAULT_READER_PREFS } from "@readly/shared";
import { api } from "@/api/client";
import ThemePanel from "@/components/ThemePanel.vue";
import { useSettingsStore } from "@/stores/settings";

vi.mock("@/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/client")>();
  return { ...actual, api: vi.fn().mockResolvedValue({}) };
});

let app: App | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-reading-theme");
  document.documentElement.removeAttribute("style");
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
});

async function mountPanel() {
  app = createApp(ThemePanel);
  app.mount(host!);
  await nextTick();
}

describe("ThemePanel", () => {
  it("点击阅读主题卡:更新 readingTheme 与 html 属性;paper 附带衬线", async () => {
    await mountPanel();
    const cards = host!.querySelectorAll<HTMLButtonElement>("[data-theme-card]");
    expect(cards).toHaveLength(5);
    const paper = Array.from(cards).find((c) => c.dataset.themeCard === "paper")!;
    paper.click();
    await nextTick();
    expect(document.documentElement.dataset.readingTheme).toBe("paper");
    const night = Array.from(cards).find((c) => c.dataset.themeCard === "night")!;
    night.click();
    await nextTick();
    expect(document.documentElement.dataset.readingTheme).toBe("night");
    expect(document.documentElement.style.getPropertyValue("--reader-font-family")).toContain("Georgia");
  });

  it("点击强调色预设:更新 --accent", async () => {
    await mountPanel();
    const swatch = host!.querySelector<HTMLButtonElement>('[data-accent="#22c55e"]')!;
    swatch.click();
    await nextTick();
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#22c55e");
  });

  it("字号滑块 input 事件更新偏好与 CSS 变量", async () => {
    await mountPanel();
    const slider = host!.querySelector<HTMLInputElement>('[data-pref="fontSize"]')!;
    slider.value = "21";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(document.documentElement.style.getPropertyValue("--reader-font-size")).toBe("21px");
  });

  it("排版四项(字体/字号/行距/页面宽度)置于面板最前且可调", async () => {
    await mountPanel();
    const labels = [...host!.querySelectorAll<HTMLElement>("p[class]")].map((p) => p.textContent ?? "");
    const first = labels.findIndex((t) => t.startsWith("字体"));
    expect(first).toBeGreaterThanOrEqual(0);
    for (const k of ["字号", "行距", "页面宽度"]) {
      expect(labels.findIndex((t) => t.startsWith(k))).toBeGreaterThan(first);
    }
    expect(labels.findIndex((t) => t === "外观")).toBeGreaterThan(labels.findIndex((t) => t.startsWith("页面宽度")));
    // 字体下拉绑定 data-pref 且含两种字体栈
    const font = host!.querySelector<HTMLSelectElement>('[data-pref="fontFamily"]')!;
    expect(font.options).toHaveLength(2);
    font.value = "serif";
    font.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    expect(useSettingsStore().prefs.fontFamily).toBe("serif");

    const width = host!.querySelector<HTMLInputElement>('[data-pref="contentWidth"]')!;
    width.value = "840";
    width.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(document.documentElement.style.getPropertyValue("--reader-width")).toBe("840px");
  });

  it("外观模式三态切换 dark 类;恢复默认还原", async () => {
    await mountPanel();
    const darkBtn = host!.querySelector<HTMLButtonElement>('[data-mode="dark"]')!;
    darkBtn.click();
    await nextTick();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    const reset = host!.querySelector<HTMLButtonElement>("[data-reset]")!;
    reset.click();
    await nextTick();
    expect(document.documentElement.style.getPropertyValue("--reader-font-size")).toBe(
      `${DEFAULT_READER_PREFS.fontSize}px`
    );
  });

  it("勾选「列表与侧栏只显示未读」:写入偏好并以 unread=1 重载列表", async () => {
    vi.mocked(api).mockImplementation((path) => {
      if (path === "/api/articles") return Promise.resolve({ items: [], nextCursor: null });
      return Promise.resolve({});
    });
    await mountPanel();
    const checkbox = [...host!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((c) =>
      c.closest("label")?.textContent?.includes("列表与侧栏只显示未读")
    )!;
    expect(checkbox).toBeTruthy();
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(useSettingsStore().prefs.unreadOnly).toBe(true);
    const last = vi.mocked(api).mock.calls.filter(([p]) => p === "/api/articles").at(-1);
    expect(last).toBeTruthy();
    expect((last![1]!.query as Record<string, unknown>).unread).toBe(1);
  });
});
