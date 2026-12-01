<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import type { ArticleDetail, ArticleListItem } from "@readly/shared";
import { api } from "@/api/client";
import ArticleMarks from "@/components/ArticleMarks.vue";
import EpisodeCard from "@/components/EpisodeCard.vue";
import { getProgress } from "@/modules/audio-progress";
import { formatDuration } from "@/modules/time";
import { usePlayerStore } from "@/stores/player";
import { usePodcastsStore } from "@/stores/podcasts";

const router = useRouter();
const store = usePodcastsStore();
const player = usePlayerStore();
const message = ref("");

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

onMounted(async () => {
  try {
    await store.loadShows();
    const first = store.shows[0];
    if (first && store.selectedFeedId === null) await store.selectShow(first.feedId);
  } catch (e) {
    message.value = e instanceof Error ? e.message : "播客列表加载失败";
  }
});

async function refresh(): Promise<void> {
  message.value = "";
  try {
    await store.loadShows();
    if (store.selectedFeedId !== null) await store.selectShow(store.selectedFeedId);
  } catch (e) {
    message.value = e instanceof Error ? e.message : "刷新失败";
  }
}

async function choose(feedId: number): Promise<void> {
  message.value = "";
  try {
    await store.selectShow(feedId);
  } catch (e) {
    message.value = e instanceof Error ? e.message : "单集加载失败";
  }
}

function playEpisode(item: ArticleListItem): void {
  if (player.current?.articleId === item.id) player.toggle();
  else void player.play(item);
}

function openEpisode(item: ArticleListItem): void {
  const feedId = store.selectedFeedId;
  void router.push({ path: "/", query: feedId !== null ? { feed: String(feedId), a: String(item.id) } : { a: String(item.id) } });
}

async function resumeLast(): Promise<void> {
  const last = player.lastPlayed;
  if (!last) return;
  try {
    const detail = await api<ArticleDetail>(`/api/articles/${last.articleId}`);
    await player.play(detail);
  } catch (e) {
    message.value = e instanceof Error ? e.message : "继续播放失败";
  }
}

// 页内播放卡片:仅当正在播放/加载的单集属于当前节目的单集列表时展示;播客页内联,便于就地拖动/倍速
const activeEpisode = computed(() => {
  const cur = player.current;
  if (!cur) return null;
  return store.episodes.find((e) => e.id === cur.articleId) ?? null;
});

function episodeProgress(item: ArticleListItem): number {
  if (player.current?.articleId === item.id && player.position > 0) return player.position;
  return getProgress(item.id)?.position ?? 0;
}

function progressPct(item: ArticleListItem): number {
  const total = item.audioDurationSec ?? 0;
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, (episodeProgress(item) / total) * 100));
}
</script>

<template>
  <div class="min-h-full bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
    <div class="mx-auto max-w-6xl px-6 py-8">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <button class="text-sm text-neutral-500 hover:underline dark:text-neutral-400" @click="router.push('/')">← 返回阅读器</button>
          <h1 class="mt-4 text-xl font-semibold">播客</h1>
          <p class="mt-1 text-sm text-neutral-500 dark:text-neutral-400">按节目聚合音频单集;播放进度只保存在本机浏览器。</p>
        </div>
        <button
          data-podcasts-refresh
          class="rounded-lg border border-neutral-300 px-4 py-2 text-sm hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
          :disabled="store.loadingShows"
          @click="refresh"
        >
          {{ store.loadingShows ? "刷新中…" : "刷新" }}
        </button>
      </div>

      <p v-if="message" class="mt-4 rounded-lg bg-red-50 px-4 py-2 text-sm text-red-600 dark:bg-red-950/30 dark:text-red-400">{{ message }}</p>

      <div v-if="player.lastPlayed" data-continue-listening class="mt-6 flex items-center gap-3 rounded-xl border border-neutral-200 px-4 py-3 dark:border-neutral-800">
        <img v-if="player.lastPlayed.coverUrl" :src="player.lastPlayed.coverUrl" alt="" class="h-12 w-12 shrink-0 rounded-lg object-cover" />
        <div class="min-w-0 flex-1">
          <p class="text-xs text-neutral-500 dark:text-neutral-400">继续收听</p>
          <p class="truncate text-sm font-medium">{{ player.lastPlayed.title }}</p>
          <p class="truncate text-xs text-neutral-500 dark:text-neutral-400">{{ player.lastPlayed.feedTitle }}</p>
        </div>
        <button
          data-continue-play
          class="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2 text-sm text-white"
          @click="void resumeLast()"
        >
          继续播放
        </button>
      </div>

      <div v-if="store.shows.length === 0 && !store.loadingShows" class="mt-10 rounded-xl border border-dashed border-neutral-300 px-6 py-12 text-center dark:border-neutral-700">
        <p class="text-sm text-neutral-500 dark:text-neutral-400">还没有播客节目。添加一个播客 RSS 后,含音频的单集会出现在这里。</p>
        <button class="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm text-white" @click="router.push('/add')">添加订阅</button>
      </div>

      <div v-else class="mt-6 grid gap-6 lg:grid-cols-[320px_1fr]">
        <aside data-show-list class="space-y-2">
          <button
            v-for="show in store.shows"
            :key="show.feedId"
            :data-show-id="show.feedId"
            class="flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors"
            :class="show.feedId === store.selectedFeedId
              ? 'border-[var(--accent)] bg-[var(--accent)]/10'
              : 'border-neutral-200 hover:bg-neutral-100 dark:border-neutral-800 dark:hover:bg-neutral-900'"
            @click="void choose(show.feedId)"
          >
            <img v-if="show.coverUrl" :src="show.coverUrl" alt="" class="h-12 w-12 shrink-0 rounded-lg object-cover" />
            <span v-else class="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-lg dark:bg-neutral-800">🎧</span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium">{{ show.title }}</span>
              <span class="mt-0.5 block truncate text-xs text-neutral-500 dark:text-neutral-400">
                {{ show.author || "未知作者" }} · {{ show.episodeCount }} 集
              </span>
            </span>
            <span v-if="show.unreadCount" class="shrink-0 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] text-white">{{ show.unreadCount }}</span>
          </button>
        </aside>

        <section class="min-w-0">
          <template v-if="store.selectedShow">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="min-w-0">
                <h2 class="truncate text-lg font-semibold">{{ store.selectedShow.title }}</h2>
                <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                  {{ store.selectedShow.author || "未知作者" }}
                  <span v-if="store.selectedShow.latestPublishedAt"> · 最新 {{ fmtDate(store.selectedShow.latestPublishedAt) }}</span>
                </p>
              </div>
              <div class="flex items-center gap-2">
                <span v-if="store.selectedShow.audioProxy" class="rounded-md bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">音频代理</span>
                <button class="text-xs text-neutral-500 hover:underline dark:text-neutral-400" @click="router.push({ path: '/', query: { feed: String(store.selectedShow.feedId) } })">
                  在阅读器中查看全部
                </button>
              </div>
            </div>

            <div v-if="activeEpisode" data-podcast-player class="mt-4">
              <EpisodeCard :article="activeEpisode" />
            </div>

            <div class="mt-4 divide-y divide-neutral-100 dark:divide-neutral-800">
              <div v-for="item in store.episodes" :key="item.id" data-podcast-episode class="flex items-center gap-3 py-3">
                <button
                  data-episode-play
                  class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white"
                  :aria-label="player.current?.articleId === item.id && player.playing ? '暂停' : '播放'"
                  @click="playEpisode(item)"
                >
                  {{ player.current?.articleId === item.id && player.playing ? "❚❚" : "▶" }}
                </button>
                <div class="min-w-0 flex-1">
                  <button data-episode-open class="block w-full min-w-0 text-left text-sm font-medium hover:underline" @click="openEpisode(item)">
                    <span v-if="!item.isRead" class="mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--accent)]" />
                    {{ item.title }}
                  </button>
                  <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                    <span>{{ fmtDate(item.publishedAt) }}</span>
                    <span v-if="item.audioDurationSec">· {{ formatDuration(item.audioDurationSec) }}</span>
                    <ArticleMarks :item="item" />
                  </div>
                  <div v-if="progressPct(item) > 0" class="mt-1.5 h-1 w-full max-w-xs overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                    <div class="h-full rounded-full bg-[var(--accent)]" :style="{ width: `${progressPct(item)}%` }" />
                  </div>
                </div>
              </div>
            </div>

            <div v-if="store.episodes.length === 0 && !store.loadingEpisodes" class="py-10 text-center text-sm text-neutral-500 dark:text-neutral-400">
              该节目还没有可播放的单集。
            </div>
            <button
              v-if="store.hasMore"
              data-podcasts-load-more
              class="mt-4 w-full rounded-lg border border-neutral-300 px-4 py-2 text-sm hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
              :disabled="store.loadingEpisodes"
              @click="void store.loadMore()"
            >
              {{ store.loadingEpisodes ? "加载中…" : "加载更多单集" }}
            </button>
          </template>
          <div v-else class="py-16 text-center text-sm text-neutral-400">选择左侧节目查看单集</div>
        </section>
      </div>
    </div>
  </div>
</template>
