import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { ArticleListItem, ArticlesPage, PodcastSummary } from "@readly/shared";
import { api } from "@/api/client";
import { useArticlesStore } from "./articles";

interface EpisodePatch {
  isRead?: boolean;
  isStarred?: boolean;
  isLater?: boolean;
}

export const usePodcastsStore = defineStore("podcasts", () => {
  const shows = ref<PodcastSummary[]>([]);
  const selectedFeedId = ref<number | null>(null);
  const episodes = ref<ArticleListItem[]>([]);
  const cursor = ref<string | null>(null);
  const hasMore = ref(false);
  const loadingShows = ref(false);
  const loadingEpisodes = ref(false);

  const selectedShow = computed(() => shows.value.find((s) => s.feedId === selectedFeedId.value) ?? null);

  async function loadShows(): Promise<void> {
    loadingShows.value = true;
    try {
      shows.value = await api<PodcastSummary[]>("/api/podcasts");
      if (selectedFeedId.value !== null && !shows.value.some((s) => s.feedId === selectedFeedId.value)) {
        selectedFeedId.value = null;
        episodes.value = [];
      }
    } finally {
      loadingShows.value = false;
    }
  }

  async function fetchEpisodes(reset: boolean): Promise<void> {
    const feedId = selectedFeedId.value;
    if (feedId === null || loadingEpisodes.value) return;
    loadingEpisodes.value = true;
    try {
      const page = await api<ArticlesPage>("/api/articles", {
        query: {
          feed_id: feedId,
          audio: 1,
          limit: 30,
          cursor: reset ? undefined : (cursor.value ?? undefined),
        },
      });
      if (reset) {
        episodes.value = page.items;
      } else {
        const seen = new Set(episodes.value.map((e) => e.id));
        episodes.value = [...episodes.value, ...page.items.filter((e) => !seen.has(e.id))];
      }
      cursor.value = page.nextCursor;
      hasMore.value = page.nextCursor !== null;
    } finally {
      loadingEpisodes.value = false;
    }
  }

  async function selectShow(feedId: number): Promise<void> {
    if (selectedFeedId.value === feedId && episodes.value.length > 0) return;
    selectedFeedId.value = feedId;
    episodes.value = [];
    cursor.value = null;
    hasMore.value = false;
    await fetchEpisodes(true);
  }

  async function loadMore(): Promise<void> {
    if (!hasMore.value || loadingEpisodes.value) return;
    await fetchEpisodes(false);
  }

  // 复用文章 store 的 PATCH 与统计刷新,再就地同步播客页列表
  async function setState(id: number, patch: EpisodePatch): Promise<void> {
    await useArticlesStore().setState(id, patch);
    const target = episodes.value.find((e) => e.id === id);
    if (target) Object.assign(target, patch);
  }

  function reset(): void {
    shows.value = [];
    selectedFeedId.value = null;
    episodes.value = [];
    cursor.value = null;
    hasMore.value = false;
  }

  return {
    shows,
    selectedFeedId,
    selectedShow,
    episodes,
    hasMore,
    loadingShows,
    loadingEpisodes,
    loadShows,
    selectShow,
    loadMore,
    setState,
    reset,
  };
});
