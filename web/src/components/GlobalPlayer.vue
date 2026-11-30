<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import { formatDuration } from "@/modules/time";
import { usePlayerStore } from "@/stores/player";
import { useReaderStore } from "@/stores/reader";

const player = usePlayerStore();
const route = useRoute();
const reader = useReaderStore();

// 移动端 Inbox 列表页底部有 MobileNav:播放器抬高一档,避免遮挡导航
const offsetForNav = computed(() => route.name === "inbox" && !reader.article);
const max = computed(() => {
  if (player.duration > 0) return player.duration;
  return player.current?.audioDurationSec ?? 0;
});
const rates = [0.75, 1, 1.25, 1.5, 1.75, 2];

function onSeek(e: Event): void {
  const value = Number((e.target as HTMLInputElement).value);
  if (Number.isFinite(value)) player.seek(value);
}
</script>

<template>
  <div
    v-if="player.current"
    data-global-player
    class="fixed inset-x-0 z-40 border-t border-neutral-200 bg-white/95 shadow-[0_-8px_24px_rgba(0,0,0,0.08)] backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/95"
    :class="offsetForNav ? 'bottom-11 md:bottom-0' : 'bottom-0'"
  >
    <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 sm:px-4">
      <img
        v-if="player.current.coverUrl"
        :src="player.current.coverUrl"
        alt=""
        class="h-11 w-11 shrink-0 rounded-lg object-cover"
      />
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-neutral-900 dark:text-neutral-100">{{ player.current.title }}</p>
        <p class="truncate text-xs text-neutral-500 dark:text-neutral-400">{{ player.current.feedTitle }}</p>
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
        <button
          data-player-skip-back
          class="rounded-md px-2 py-1 text-xs text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          aria-label="后退 15 秒"
          @click="player.skip(-15)"
        >
          −15
        </button>
        <button
          data-player-toggle
          class="rounded-full bg-[var(--accent)] px-3 py-1.5 text-sm text-white"
          :aria-label="player.playing ? '暂停' : '播放'"
          @click="player.toggle()"
        >
          {{ player.playing ? "❚❚" : player.loading ? "…" : "▶" }}
        </button>
        <button
          data-player-skip-forward
          class="rounded-md px-2 py-1 text-xs text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          aria-label="前进 30 秒"
          @click="player.skip(30)"
        >
          +30
        </button>
      </div>

      <div class="flex min-w-[160px] flex-1 items-center gap-2">
        <span class="w-10 shrink-0 text-right text-[11px] tabular-nums text-neutral-500">{{ formatDuration(player.position) || "0:00" }}</span>
        <input
          data-player-seek
          type="range"
          min="0"
          :max="Math.max(max, 1)"
          step="1"
          :value="player.position"
          class="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
          aria-label="播放进度"
          @input="onSeek"
        />
        <span class="w-10 shrink-0 text-[11px] tabular-nums text-neutral-500">{{ formatDuration(max) || "0:00" }}</span>
      </div>

      <select
        data-player-rate
        class="shrink-0 rounded-md border border-neutral-200 bg-white px-1.5 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
        :value="player.playbackRate"
        aria-label="播放速度"
        @change="player.setRate(Number(($event.target as HTMLSelectElement).value))"
      >
        <option v-for="r in rates" :key="r" :value="r">{{ r }}×</option>
      </select>
      <button
        data-player-close
        class="shrink-0 rounded-md px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        aria-label="关闭播放器"
        @click="player.close()"
      >
        ✕
      </button>
    </div>
    <div v-if="player.error" data-player-error class="mx-auto flex max-w-6xl items-center gap-3 px-4 pb-2 text-xs text-red-600 dark:text-red-400">
      <span class="min-w-0 flex-1">{{ player.error }}</span>
      <button
        v-if="player.canSuggestProxy"
        data-player-retry-proxy
        class="shrink-0 rounded-md border border-red-300 px-2 py-0.5 hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-950/40"
        @click="void player.retryWithProxy()"
      >
        用代理重试
      </button>
    </div>
  </div>
</template>
