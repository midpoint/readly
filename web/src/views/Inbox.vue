<script lang="ts">
// 分隔线宽度钳制区间(与 sanitizePrefs 的两端一致);具名导出供测试引用
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 420;
export const LIST_MIN = 300;
export const LIST_MAX = 600;

// 进行中拖拽的清理句柄(模块级,非实例态):拖拽未结束即卸载时由 onUnmounted 兜底撤除
// window/把手监听,否则监听泄漏并会在已卸载组件上继续写偏好
let activeDragCleanup: (() => void) | null = null;
</script>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { LocationQueryRaw } from "vue-router";
import { DEFAULT_READER_PREFS, type ArticleView } from "@readly/shared";
import ArticleList from "@/components/ArticleList.vue";
import MobileNav from "@/components/MobileNav.vue";
import ReaderPane from "@/components/ReaderPane.vue";
import ShortcutHelp from "@/components/ShortcutHelp.vue";
import Sidebar from "@/components/Sidebar.vue";
import { useShortcutHelp } from "@/composables/useShortcutHelp";
import { useAnalysisStore } from "@/stores/analysis";
import { useArticlesStore } from "@/stores/articles";
import { useFeedsStore } from "@/stores/feeds";
import { usePlayerStore } from "@/stores/player";
import { useReaderStore } from "@/stores/reader";
import { useSettingsStore } from "@/stores/settings";

const route = useRoute();
const router = useRouter();
const feedsStore = useFeedsStore();
const articles = useArticlesStore();
const reader = useReaderStore();
const player = usePlayerStore();
const settings = useSettingsStore();
const { showShortcutHelp, toggleShortcutHelp, closeShortcutHelp } = useShortcutHelp();

function numParam(v: unknown): number | null {
  return typeof v === "string" && Number.isInteger(Number(v)) ? Number(v) : null;
}

// URL → store:只在状态确实不同时才变更,守卫覆盖 setFilter 与 open/close 两条路径,
// 使 Sidebar 的「replace + setFilter」双写与本次 replace 都不会形成回环。
async function applyRouteQuery(): Promise<void> {
  const viewParam = typeof route.query.view === "string" ? route.query.view : "all";
  const view: ArticleView = (["all", "unread", "starred", "later"] as const).includes(viewParam as ArticleView)
    ? (viewParam as ArticleView)
    : "all";
  const feedId = numParam(route.query.feed);
  const categoryId = numParam(route.query.category);
  const filterChanged =
    view !== articles.view || feedId !== articles.feedId || categoryId !== articles.categoryId;
  // 冷启动(URL 无参 == store 默认值)也必须触发首次拉取,故叠加「未加载过」条件;
  // 订阅集合变化(加源)置位的 stale 同样绕过 loaded 守卫强制重拉
  if (filterChanged || !articles.loaded || articles.stale) {
    await articles.setFilter(view, feedId, categoryId);
  }
  const articleId = numParam(route.query.a);
  if (articleId !== null) {
    if (articleId !== reader.article?.id) {
      // ?a= 深链打开与列表点击同语义:打开即按偏好标记已读
      void reader
        .open(articleId)
        .then(() => {
          if (!settings.prefs.autoMarkReadOnOpen) return;
          const item = articles.items.find((i) => i.id === articleId);
          if (item && !item.isRead) void articles.setState(articleId, { isRead: true }).catch(() => undefined);
        })
        .catch(() => undefined);
    }
  } else if (reader.article) {
    reader.close();
  }
}

// replace 被并发导航(如浏览器返回/popstate 处理中)打断时静默失败,下一拍重试一次,
// 保证 URL 与已打开文章最终一致(后一个用户动作胜出)
function replaceQuery(query: LocationQueryRaw): void {
  void router.replace({ query }).catch(() => {
    window.setTimeout(() => {
      void router.replace({ query }).catch(() => undefined);
    }, 0);
  });
}

// store → URL:保留其余查询参数,仅增删 a;目标与当前一致时 no-op,避免多余导航
function setArticleParam(id: number | null): void {
  const current = typeof route.query.a === "string" ? route.query.a : null;
  if (current === (id === null ? null : String(id))) return;
  const query: LocationQueryRaw = {};
  for (const [k, v] of Object.entries(route.query)) {
    if (k === "a" || v == null) continue;
    query[k] = Array.isArray(v) ? v.filter((x): x is string => x !== null) : v;
  }
  if (id !== null) query.a = String(id);
  replaceQuery(query);
}

onMounted(async () => {
  // 文档级键盘监听:冷加载(未点击任意区域)即可用快捷键;输入框守卫在 onKey 内
  document.addEventListener("keydown", onKey);
  // 视口门控:≥1024px(md 以上)渲染分隔线;窄屏仍自动堆叠
  window.addEventListener("resize", onWindowResize);
  await feedsStore.load();
  // 后台接线:镜像同步与聚类偏好就绪(失败静默,不阻塞首屏)
  void useAnalysisStore().init().catch(() => undefined);
  void applyRouteQuery().catch(() => undefined);
});

onUnmounted(() => {
  document.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", onWindowResize);
  activeDragCleanup?.(); // 拖拽中卸载:撤除把手/window 监听
});

watch(
  () => route.fullPath,
  () => {
    void applyRouteQuery().catch(() => undefined);
  }
);

// 关闭阅读面板:store 置空 + 清掉 URL 的 a(Esc 与移动端返回按钮共用同一路径)
function closeArticle(): void {
  reader.close();
  setArticleParam(null);
}

// 找到方向上的第一个未读并打开;到列表尾部(j 方向)自动加载一页再找一次
async function jumpUnread(dir: 1 | -1): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const list = articles.items;
    if (list.length > 0) {
      const cur = list.findIndex((i) => i.id === articles.currentId);
      let idx = cur === -1 ? (dir === 1 ? 0 : list.length - 1) : cur + dir;
      while (idx >= 0 && idx < list.length) {
        const item = list[idx];
        if (item && !item.isRead && item.id !== articles.currentId) {
          await selectArticle(item.id);
          return;
        }
        idx += dir;
      }
    }
    if (dir === 1 && attempt === 0 && articles.hasMore) {
      await articles.loadMore();
      continue;
    }
    return;
  }
}

function onKey(e: KeyboardEvent) {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key === "?") {
    toggleShortcutHelp();
    return;
  }
  if (e.key === "Escape" && showShortcutHelp.value) {
    closeShortcutHelp();
    return;
  }
  // 浮层打开时屏蔽其余快捷键(防静默后台改动);? 与 Esc 已在上面处理
  if (showShortcutHelp.value) return;
  // 播放器有单集时,空格切换播放/暂停(不劫持输入框,上面已排除)
  if (e.key === " " && player.current) {
    e.preventDefault();
    player.toggle();
    return;
  }
  if (e.key === "j") {
    void jumpUnread(1).catch(() => undefined);
  } else if (e.key === "k") {
    void jumpUnread(-1).catch(() => undefined);
  } else if (e.key === "Escape") {
    closeArticle();
  } else if (reader.article) {
    if (e.key === "s")
      void articles.setState(reader.article.id, { isStarred: !reader.article.isStarred }).catch(() => undefined);
    if (e.key === "m")
      void articles.setState(reader.article.id, { isRead: !reader.article.isRead }).catch(() => undefined);
    if (e.key === "v")
      void articles.setState(reader.article.id, { isLater: !reader.article.isLater }).catch(() => undefined);
  }
}

async function selectArticle(id: number) {
  try {
    await reader.open(id);
  } catch {
    return;
  }
  setArticleParam(id);
  const item = articles.items.find((i) => i.id === id);
  if (settings.prefs.autoMarkReadOnOpen && item && !item.isRead) {
    void articles.setState(id, { isRead: true }).catch(() => undefined);
  }
}

// —— 分隔线拖拽调宽(≥1024px 启用;写入经 settings.updatePrefs → sanitizePrefs 钳制)——
const WIDE_MIN = 1024;
const wideEnough = ref(typeof window !== "undefined" ? window.innerWidth >= WIDE_MIN : false);
function onWindowResize(): void {
  wideEnough.value = window.innerWidth >= WIDE_MIN;
}

// 宽度经 CSS 变量下发;窄屏不渲染该样式,宽度退回既有 Tailwind 类
const layoutStyle = computed(() =>
  wideEnough.value
    ? {
        "--side-w": `${settings.prefs.sidebarWidth}px`,
        "--list-w": `${settings.prefs.listWidth}px`,
      }
    : undefined
);

function resizeSidebar(deltaX: number): void {
  settings.updatePrefs({ sidebarWidth: settings.prefs.sidebarWidth + deltaX });
}
function resizeList(deltaX: number): void {
  settings.updatePrefs({ listWidth: settings.prefs.listWidth + deltaX });
}

const dragging = ref(false);

// 把手键盘:←/→ ±16px,Shift 加速 ×4(64px);与拖拽共用同一写入路径(经 sanitizePrefs 钳制)
function nudge(kind: "sidebar" | "list", dir: 1 | -1, e: KeyboardEvent): void {
  const step = (e.shiftKey ? 4 : 1) * 16 * dir;
  if (kind === "sidebar") resizeSidebar(step);
  else resizeList(step);
}

function startDrag(kind: "sidebar" | "list", e: PointerEvent): void {
  e.preventDefault();
  const startX = e.clientX;
  const handle = e.currentTarget as HTMLElement;
  try {
    handle.setPointerCapture(e.pointerId);
  } catch {
    // jsdom 等环境无 setPointerCapture
  }
  dragging.value = true;
  // 拖拽全程以起点为唯一基准(每次 move 都对 startX 计算,避免累计漂移);
  // 写入统一走 resizeSidebar/resizeList:传「目标 - 当前」的增量,
  // 与直接设为目标等价(sanitizePrefs 为单调钳制,clamp(当前 + 目标 - 当前) === clamp(目标))
  const base = kind === "sidebar" ? settings.prefs.sidebarWidth : settings.prefs.listWidth;
  const move = (ev: PointerEvent): void => {
    const target = base + (ev.clientX - startX);
    if (kind === "sidebar") resizeSidebar(target - settings.prefs.sidebarWidth);
    else resizeList(target - settings.prefs.listWidth);
  };
  const cleanup = (): void => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", cleanup);
    handle.removeEventListener("pointercancel", cleanup);
    window.removeEventListener("pointerup", cleanup);
    window.removeEventListener("pointercancel", cleanup);
    dragging.value = false;
    // 只在自己仍是当前拖拽时置空(多点触控可能已有后继拖拽接管该句柄)
    if (activeDragCleanup === cleanup) activeDragCleanup = null;
  };
  activeDragCleanup = cleanup; // 交由 onUnmounted 兜底(拖拽中卸载)
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", cleanup);
  handle.addEventListener("pointercancel", cleanup);
  window.addEventListener("pointerup", cleanup);
  window.addEventListener("pointercancel", cleanup);
}

function resetDivider(kind: "sidebar" | "list"): void {
  if (kind === "sidebar") settings.updatePrefs({ sidebarWidth: DEFAULT_READER_PREFS.sidebarWidth });
  else settings.updatePrefs({ listWidth: DEFAULT_READER_PREFS.listWidth });
}
</script>

<template>
  <div
    class="flex h-full flex-col bg-white md:flex-row dark:bg-neutral-950"
    :class="dragging ? 'select-none' : ''"
    :style="layoutStyle"
  >
    <Sidebar class="hidden md:flex" :style="wideEnough ? { width: 'var(--side-w)' } : undefined" />
    <div
      v-if="wideEnough"
      data-resize-handle="sidebar"
      role="separator"
      aria-orientation="vertical"
      :aria-valuenow="settings.prefs.sidebarWidth"
      :aria-valuemin="SIDEBAR_MIN"
      :aria-valuemax="SIDEBAR_MAX"
      tabindex="0"
      title="拖拽调节宽度,双击恢复默认"
      class="hidden w-1 shrink-0 cursor-col-resize bg-neutral-200 transition-colors hover:bg-[var(--accent)] md:block dark:bg-neutral-800"
      @pointerdown="startDrag('sidebar', $event)"
      @dblclick="resetDivider('sidebar')"
      @keydown.left.prevent="nudge('sidebar', -1, $event)"
      @keydown.right.prevent="nudge('sidebar', 1, $event)"
    />
    <div class="flex min-h-0 min-w-0 flex-1">
      <div
        class="w-full shrink-0 overflow-hidden md:border-r md:border-neutral-200 dark:md:border-neutral-800"
        :class="[reader.article ? 'hidden md:block' : 'block', wideEnough ? '' : 'md:w-[380px]']"
        :style="wideEnough ? { width: 'var(--list-w)' } : undefined"
      >
        <ArticleList />
      </div>
      <div
        v-if="wideEnough && reader.article"
        data-resize-handle="list"
        role="separator"
        aria-orientation="vertical"
        :aria-valuenow="settings.prefs.listWidth"
        :aria-valuemin="LIST_MIN"
        :aria-valuemax="LIST_MAX"
        tabindex="0"
        title="拖拽调节宽度,双击恢复默认"
        class="hidden w-1 shrink-0 cursor-col-resize bg-neutral-200 transition-colors hover:bg-[var(--accent)] md:block dark:bg-neutral-800"
        @pointerdown="startDrag('list', $event)"
        @dblclick="resetDivider('list')"
        @keydown.left.prevent="nudge('list', -1, $event)"
        @keydown.right.prevent="nudge('list', 1, $event)"
      />
      <ReaderPane v-if="reader.article" @close="closeArticle" />
      <div v-else class="hidden flex-1 items-center justify-center text-sm text-neutral-400 md:flex">选择左侧文章开始阅读</div>
    </div>
    <MobileNav v-if="!reader.article" />
    <ShortcutHelp />
  </div>
</template>
