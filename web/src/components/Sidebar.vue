<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { ComponentPublicInstance } from "vue";
import { useRouter } from "vue-router";
import type { Feed } from "@readly/shared";
import FeedUrlEditor from "@/components/FeedUrlEditor.vue";
import { useAnalysisStore } from "@/stores/analysis";
import { useArticlesStore } from "@/stores/articles";
import { useFeedsStore } from "@/stores/feeds";
import { useSettingsStore } from "@/stores/settings";

const feedsStore = useFeedsStore();
const articles = useArticlesStore();
const settings = useSettingsStore();
const router = useRouter();

const stats = computed(() => feedsStore.stats);

function select(view: "all" | "unread" | "starred" | "later", feedId: number | null = null, categoryId: number | null = null) {
  const query: Record<string, string> = {};
  if (view !== "all") query.view = view;
  if (feedId !== null) query.feed = String(feedId);
  if (categoryId !== null) query.category = String(categoryId);
  void router.replace({ path: "/", query });
  void articles.setFilter(view, feedId, categoryId).catch(() => undefined);
}

function visibleFeeds(categoryId: number | null) {
  return feedsStore.feeds.filter(
    (f) =>
      (categoryId === null ? f.categoryId === null : f.categoryId === categoryId) &&
      (!settings.prefs.unreadOnly || f.unreadCount > 0)
  );
}

const visibleCategories = computed(() =>
  settings.prefs.unreadOnly
    ? feedsStore.categories.filter((c) => visibleFeeds(c.id).length > 0)
    : feedsStore.categories
);

const navItem = "flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-sm text-left hover:bg-neutral-200/60 dark:hover:bg-neutral-800";
const menuItem = "block w-full px-3 py-1.5 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800";

const catNavItem =
  "flex min-w-0 flex-1 items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm font-medium text-neutral-500 hover:bg-neutral-200/60 dark:hover:bg-neutral-800";

function isCollapsed(categoryId: number): boolean {
  return settings.prefs.collapsedCategoryIds.includes(categoryId);
}

function toggleCollapse(categoryId: number): void {
  const ids = settings.prefs.collapsedCategoryIds;
  settings.updatePrefs({
    collapsedCategoryIds: ids.includes(categoryId) ? ids.filter((id) => id !== categoryId) : [...ids, categoryId],
  });
}

// —— 刷新订阅 ——
type RefreshStatus = "idle" | "busy" | "done" | "error";
const refreshStatus = ref<RefreshStatus>("idle");
let refreshTimer: number | undefined;

const refreshLabel = computed(() => {
  switch (refreshStatus.value) {
    case "busy":
      return "刷新中…";
    case "done":
      return "已刷新";
    case "error":
      return "刷新失败";
    default:
      return "刷新订阅";
  }
});

async function refreshFeeds(): Promise<void> {
  if (refreshStatus.value === "busy") return;
  refreshStatus.value = "busy";
  try {
    await feedsStore.refreshAll();
    refreshStatus.value = "done";
  } catch {
    refreshStatus.value = "error";
  }
  // 刷新结果已定;重载失败不改写状态(否则刷新成功却显示「刷新失败」)
  try {
    await feedsStore.load();
    await articles.load(true);
  } catch {
    // 重载失败静默
  }
  // 刷新结果进入服务端后,增量同步进本地镜像(未初始化时 store 内部直接返回)
  void useAnalysisStore().syncIncremental();
  // 短暂展示结果后还原(重复触发时重置计时)
  if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    refreshStatus.value = "idle";
    refreshTimer = undefined;
  }, 2000);
}

// —— 源项管理菜单 ——
const menuFeedId = ref<number | null>(null);
const menuMode = ref<"root" | "move">("root");
const renamingId = ref<number | null>(null);
const renameTitle = ref("");
const editingUrlFeed = ref<Feed | null>(null);

function startEditUrl(feed: Feed): void {
  closeMenu();
  editingUrlFeed.value = feed;
}

function closeMenu(): void {
  menuFeedId.value = null;
  menuMode.value = "root";
  renamingId.value = null;
}

// 音频代理开关:失败静默(菜单已关闭,源保持原状),用户可再次操作
async function toggleAudioProxy(feed: Feed): Promise<void> {
  closeMenu();
  try {
    await feedsStore.setAudioProxy(feed.id, !feed.audioProxy);
  } catch {
    // 静默:网络/鉴权失败时保持原状态
  }
}

function toggleMenu(feedId: number): void {
  if (menuFeedId.value === feedId) {
    closeMenu();
    return;
  }
  menuFeedId.value = feedId;
  menuMode.value = "root";
  renamingId.value = null;
}

function onDocumentClick(): void {
  if (menuFeedId.value !== null) closeMenu();
}

function onDocumentKeydown(e: KeyboardEvent): void {
  if (e.key === "Escape" && menuFeedId.value !== null) closeMenu();
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("keydown", onDocumentKeydown);
});

onUnmounted(() => {
  document.removeEventListener("click", onDocumentClick);
  document.removeEventListener("keydown", onDocumentKeydown);
  if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
});

function startRename(feed: Feed): void {
  menuMode.value = "root";
  renameTitle.value = feed.title;
  renamingId.value = feed.id;
}

function cancelRename(): void {
  // Esc 取消重命名并收起菜单(输入框上的 .stop 会拦住 document 级 Esc 关闭)
  closeMenu();
}

// 函数式 ref 在每次 vnode patch(键入重渲染)都会被调用;WeakSet 守卫保证仅首次聚焦+全选,
// 否则每敲一键都会重新 select() 全选,输入不可用
const focusedOnce = new WeakSet<Element>();

function focusRename(el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLInputElement && !focusedOnce.has(el)) {
    focusedOnce.add(el);
    el.focus();
    el.select();
  }
}

async function submitRename(feed: Feed): Promise<void> {
  if (renamingId.value !== feed.id) return; // Enter 后失焦会再次触发,去重
  const title = renameTitle.value.trim();
  closeMenu();
  if (!title || title === feed.title) return;
  try {
    await feedsStore.renameFeed(feed.id, title);
  } catch {
    // 失败静默:load() 回滚为服务端真实标题
  }
}

async function moveTo(feed: Feed, categoryId: number | null): Promise<void> {
  closeMenu();
  try {
    await feedsStore.moveFeed(feed.id, categoryId);
  } catch {
    // 失败静默,源保持原位
  }
}

async function confirmDelete(feed: Feed): Promise<void> {
  closeMenu();
  if (!window.confirm(`删除订阅「${feed.title}」及其全部文章?`)) return;
  try {
    await feedsStore.removeFeed(feed.id);
    articles.markStale(); // 订阅集合已变:标记列表失效,返回阅读器时重拉(复用本文件既有 store 绑定)
  } catch {
    // 失败静默
  }
}
</script>

<template>
  <aside class="flex h-full w-64 shrink-0 flex-col border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-200">
    <div class="flex items-center justify-between px-4 py-3">
      <h1 class="text-base font-semibold">Readly</h1>
      <button class="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-white" @click="router.push('/add')">
        添加订阅
      </button>
    </div>
    <nav class="space-y-0.5 px-2">
      <button :class="navItem" @click="select('all')">
        <span>全部文章</span>
      </button>
      <button :class="navItem" @click="select('unread')">
        <span>未读</span>
        <span v-if="stats?.unreadTotal" class="text-xs text-neutral-500">{{ stats.unreadTotal }}</span>
      </button>
      <button :class="navItem" @click="select('starred')">
        <span>收藏</span>
        <span v-if="stats?.starredTotal" class="text-xs text-neutral-500">{{ stats.starredTotal }}</span>
      </button>
      <button :class="navItem" @click="select('later')">
        <span>稍后读</span>
        <span v-if="stats?.laterTotal" class="text-xs text-neutral-500">{{ stats.laterTotal }}</span>
      </button>
      <button :class="navItem" @click="router.push('/podcasts')">
        <span>播客</span>
      </button>
      <button :class="navItem" @click="router.push('/events')">
        <span>事件</span>
      </button>
      <button :class="navItem" @click="router.push('/keywords')">
        <span>关键词</span>
      </button>
    </nav>
    <div class="mt-4 flex-1 overflow-y-auto px-2 pb-4">
      <template v-for="cat in visibleCategories" :key="cat.id">
        <div class="mt-2 flex items-center">
          <button
            class="shrink-0 rounded-md px-1.5 py-1 text-xs text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            :aria-label="isCollapsed(cat.id) ? '展开分类' : '折叠分类'"
            :aria-expanded="!isCollapsed(cat.id)"
            :data-collapse="cat.id"
            @click="toggleCollapse(cat.id)"
          >
            {{ isCollapsed(cat.id) ? "▸" : "▾" }}
          </button>
          <button :class="catNavItem" @click="select('all', null, cat.id)">
            <span class="truncate">{{ cat.name }}</span>
            <span v-if="stats?.perCategory[cat.id]" class="text-xs">{{ stats.perCategory[cat.id] }}</span>
          </button>
        </div>
        <template v-if="!isCollapsed(cat.id)">
        <div v-for="feed in visibleFeeds(cat.id)" :key="feed.id" class="group relative flex items-center">
          <input
            v-if="renamingId === feed.id"
            :ref="focusRename"
            v-model="renameTitle"
            class="mx-1 w-full min-w-0 rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm outline-none focus:border-[var(--accent)] dark:border-neutral-700 dark:bg-neutral-900"
            @click.stop
            @keydown.enter.prevent="submitRename(feed)"
            @keydown.esc.stop="cancelRename"
            @blur="submitRename(feed)"
          />
          <template v-else>
            <button :class="[navItem, 'min-w-0 flex-1 pl-6']" @click="select('all', feed.id, null)">
              <span class="truncate">{{ feed.title }}</span>
              <span v-if="feed.unreadCount" class="text-xs text-neutral-500">{{ feed.unreadCount }}</span>
            </button>
            <button
              class="mr-1 shrink-0 rounded-md px-1.5 py-1 text-xs text-neutral-400 opacity-100 hover:bg-neutral-200/60 hover:text-neutral-600 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 dark:hover:bg-neutral-800"
              aria-label="源管理菜单"
              @click.stop="toggleMenu(feed.id)"
            >
              ⋯
            </button>
          </template>
          <div
            v-if="menuFeedId === feed.id && renamingId !== feed.id"
            class="absolute right-1 top-full z-20 mt-1 w-40 overflow-hidden rounded-lg border border-neutral-200 bg-white py-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
            @click.stop
          >
            <template v-if="menuMode === 'root'">
              <button :class="menuItem" @click="startRename(feed)">重命名</button>
              <button :class="menuItem" @click="startEditUrl(feed)">编辑网址</button>
              <button v-if="feed.isPodcast" :class="menuItem" @click="void toggleAudioProxy(feed)">
                音频代理:{{ feed.audioProxy ? "开" : "关" }}
              </button>
              <button :class="menuItem" @click="menuMode = 'move'">移动到</button>
              <button :class="[menuItem, 'text-red-600 dark:text-red-400']" @click="confirmDelete(feed)">删除</button>
            </template>
            <template v-else>
              <button :class="menuItem" @click="moveTo(feed, null)">未分类</button>
              <button v-for="c in feedsStore.categories" :key="c.id" :class="menuItem" @click="moveTo(feed, c.id)">
                {{ c.name }}
              </button>
            </template>
          </div>
        </div>
        </template>
      </template>
      <button
        v-if="!settings.prefs.unreadOnly || visibleFeeds(null).length > 0"
        :class="[navItem, 'mt-2 font-medium text-neutral-500']"
        @click="select('all')"
      >
        <span>未分类</span>
      </button>
      <div v-for="feed in visibleFeeds(null)" :key="feed.id" class="group relative flex items-center">
        <input
          v-if="renamingId === feed.id"
          :ref="focusRename"
          v-model="renameTitle"
          class="mx-1 w-full min-w-0 rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm outline-none focus:border-[var(--accent)] dark:border-neutral-700 dark:bg-neutral-900"
          @click.stop
          @keydown.enter.prevent="submitRename(feed)"
          @keydown.esc.stop="cancelRename"
          @blur="submitRename(feed)"
        />
        <template v-else>
          <button :class="[navItem, 'min-w-0 flex-1 pl-6']" @click="select('all', feed.id, null)">
            <span class="truncate">{{ feed.title }}</span>
            <span v-if="feed.unreadCount" class="text-xs text-neutral-500">{{ feed.unreadCount }}</span>
          </button>
          <button
            class="mr-1 shrink-0 rounded-md px-1.5 py-1 text-xs text-neutral-400 opacity-100 hover:bg-neutral-200/60 hover:text-neutral-600 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 dark:hover:bg-neutral-800"
            aria-label="源管理菜单"
            @click.stop="toggleMenu(feed.id)"
          >
            ⋯
          </button>
        </template>
        <div
          v-if="menuFeedId === feed.id && renamingId !== feed.id"
          class="absolute right-1 top-full z-20 mt-1 w-40 overflow-hidden rounded-lg border border-neutral-200 bg-white py-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
          @click.stop
        >
          <template v-if="menuMode === 'root'">
            <button :class="menuItem" @click="startRename(feed)">重命名</button>
            <button :class="menuItem" @click="startEditUrl(feed)">编辑网址</button>
            <button v-if="feed.isPodcast" :class="menuItem" @click="void toggleAudioProxy(feed)">
              音频代理:{{ feed.audioProxy ? "开" : "关" }}
            </button>
            <button :class="menuItem" @click="menuMode = 'move'">移动到</button>
            <button :class="[menuItem, 'text-red-600 dark:text-red-400']" @click="confirmDelete(feed)">删除</button>
          </template>
          <template v-else>
            <button :class="menuItem" @click="moveTo(feed, null)">未分类</button>
            <button v-for="c in feedsStore.categories" :key="c.id" :class="menuItem" @click="moveTo(feed, c.id)">
              {{ c.name }}
            </button>
          </template>
        </div>
      </div>
    </div>
    <div class="border-t border-neutral-200 p-3 dark:border-neutral-800">
      <button
        class="w-full rounded-lg px-3 py-1.5 text-left text-sm text-neutral-500 hover:bg-neutral-200/60 dark:hover:bg-neutral-800"
        @click="router.push('/settings')"
      >
        设置
      </button>
      <button
        class="w-full rounded-lg px-3 py-1.5 text-left text-sm text-neutral-500 hover:bg-neutral-200/60 disabled:opacity-60 dark:hover:bg-neutral-800"
        :disabled="refreshStatus === 'busy'"
        @click="refreshFeeds"
      >
        {{ refreshLabel }}
      </button>
    </div>
    <FeedUrlEditor
      v-if="editingUrlFeed"
      :feed="editingUrlFeed"
      @close="editingUrlFeed = null"
      @saved="articles.markStale()"
    />
  </aside>
</template>
