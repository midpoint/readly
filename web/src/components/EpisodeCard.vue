<script setup lang="ts">
import { computed } from "vue";
import type { ArticleListItem } from "@readly/shared";
import { formatDuration } from "@/modules/time";
import { usePlayerStore } from "@/stores/player";

// 阅读页传详情、播客页传列表项:两者共有音频与展示字段
const props = defineProps<{ article: ArticleListItem }>();
const player = usePlayerStore();

const active = computed(() => player.current?.articleId === props.article.id);
const isPlaying = computed(() => active.value && player.playing);
const total = computed(() => {
  if (active.value && player.duration > 0) return player.duration;
  return props.article.audioDurationSec ?? 0;
});
const progressPct = computed(() => {
  if (!active.value || total.value <= 0) return 0;
  return Math.min(100, Math.max(0, (player.position / total.value) * 100));
});
const episodeLabel = computed(() => {
  const { seasonNumber, episodeNumber } = props.article;
  if (seasonNumber && episodeNumber) return `第 ${seasonNumber} 季 · 第 ${episodeNumber} 集`;
  if (episodeNumber) return `第 ${episodeNumber} 集`;
  if (seasonNumber) return `第 ${seasonNumber} 季`;
  return null;
});

function toggle(): void {
  if (active.value) player.toggle();
  else void player.play(props.article);
}
</script>

<template>
  <div
    data-episode-card
    class="mx-auto mt-3 w-full max-w-[var(--reader-width,720px)] rounded-xl border border-neutral-200 px-4 py-3 dark:border-neutral-800"
  >
    <div class="flex items-center gap-3">
      <img
        v-if="article.imageUrl || article.feedIconUrl"
        :src="article.imageUrl ?? article.feedIconUrl ?? ''"
        alt=""
        class="h-16 w-16 shrink-0 rounded-lg object-cover"
      />
      <div class="min-w-0 flex-1">
        <p v-if="episodeLabel" class="text-xs text-neutral-500 dark:text-neutral-400">{{ episodeLabel }}</p>
        <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
          <span v-if="formatDuration(total)">{{ formatDuration(total) }}</span>
          <span v-if="active && player.position > 0"> · 已听 {{ formatDuration(player.position) }}</span>
        </p>
        <div class="mt-2 h-1 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
          <div class="h-full rounded-full bg-[var(--accent)]" :style="{ width: `${progressPct}%` }" />
        </div>
      </div>
      <button
        data-episode-toggle
        class="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2 text-sm text-white"
        :aria-label="isPlaying ? '暂停' : '播放'"
        @click="toggle"
      >
        {{ isPlaying ? "暂停" : "播放" }}
      </button>
    </div>
    <p v-if="active && player.error" class="mt-2 text-xs text-red-600 dark:text-red-400">{{ player.error }}</p>
  </div>
</template>
