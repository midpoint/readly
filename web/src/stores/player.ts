import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, ApiError, getToken } from "@/api/client";
import {
  getProgress,
  loadPlayerPrefs,
  resumePosition,
  sanitizeRate,
  savePlayerPrefs,
  saveProgress,
  type LastPlayedSnapshot,
} from "@/modules/audio-progress";
import type { ArticleDetail, ArticleListItem } from "@readly/shared";
import { useFeedsStore } from "./feeds";

export interface PlayerEpisode {
  articleId: number;
  feedId: number;
  title: string;
  feedTitle: string;
  coverUrl: string | null;
  audioUrl: string | null;
  audioDurationSec: number | null;
  audioProxy: boolean;
}

export type EpisodeSource = Pick<
  ArticleListItem,
  "id" | "feedId" | "feedTitle" | "title" | "imageUrl" | "feedIconUrl" | "audioUrl" | "audioDurationSec" | "audioProxy"
>;

function toEpisode(source: EpisodeSource): PlayerEpisode {
  return {
    articleId: source.id,
    feedId: source.feedId,
    title: source.title,
    feedTitle: source.feedTitle,
    coverUrl: source.imageUrl ?? source.feedIconUrl,
    audioUrl: source.audioUrl,
    audioDurationSec: source.audioDurationSec,
    audioProxy: source.audioProxy,
  };
}

let audioEl: HTMLAudioElement | null = null;
let generation = 0;
let loadedId: number | null = null;
let pendingResume = 0;
let lastSavedAt = 0;
let sessionWired = false;

const SAVE_INTERVAL_MS = 5000;

export const usePlayerStore = defineStore("player", () => {
  const current = ref<PlayerEpisode | null>(null);
  const playing = ref(false);
  const loading = ref(false);
  const position = ref(0);
  const duration = ref(0);
  const playbackRate = ref(1);
  const error = ref<string | null>(null);
  const canSuggestProxy = ref(false);
  const lastPlayed = ref<LastPlayedSnapshot | null>(null);

  const hasEpisode = computed(() => current.value !== null);

  function saveNow(completed = false): void {
    const ep = current.value;
    const el = audioEl;
    if (!ep || !el) return;
    const pos = Number.isFinite(el.currentTime) ? el.currentTime : position.value;
    const dur = Number.isFinite(duration.value) && duration.value > 0 ? duration.value : null;
    saveProgress(ep.articleId, {
      position: completed ? 0 : pos,
      duration: dur,
      completed,
    });
    lastPlayed.value = {
      articleId: ep.articleId,
      title: ep.title,
      feedTitle: ep.feedTitle,
      coverUrl: ep.coverUrl,
      position: completed ? 0 : pos,
      duration: dur,
      updatedAt: new Date().toISOString(),
    };
    savePlayerPrefs({ playbackRate: playbackRate.value, lastPlayed: lastPlayed.value });
  }

  function throttledSave(): void {
    const now = Date.now();
    if (now - lastSavedAt < SAVE_INTERVAL_MS) return;
    lastSavedAt = now;
    saveNow();
  }

  function clearMediaSession(): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.metadata = null;
    } catch {
      // 忽略
    }
    for (const action of ["play", "pause", "seekbackward", "seekforward", "seekto", "stop"] as const) {
      try {
        ms.setActionHandler(action, null);
      } catch {
        // 浏览器不支持该 action
      }
    }
  }

  function updatePositionState(): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    if (typeof ms.setPositionState !== "function") return;
    if (!(duration.value > 0) || !Number.isFinite(duration.value)) return;
    try {
      ms.setPositionState({
        duration: duration.value,
        playbackRate: playbackRate.value,
        position: Math.min(Math.max(0, position.value), duration.value),
      });
    } catch {
      // 忽略非法状态
    }
  }

  function wireMediaSession(): void {
    if (sessionWired) return;
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    sessionWired = true;
    const ms = navigator.mediaSession;
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => void toggle()],
      ["pause", () => pause()],
      ["stop", () => close()],
      ["seekbackward", (d) => skip(-(d.seekOffset ?? 15))],
      ["seekforward", (d) => skip(d.seekOffset ?? 30)],
      [
        "seekto",
        (d) => {
          if (typeof d.seekTime === "number") seek(d.seekTime);
        },
      ],
    ];
    for (const [action, handler] of handlers) {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // 浏览器不支持该 action
      }
    }
  }

  function syncMetadata(): void {
    const ep = current.value;
    if (!ep) return;
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    if (typeof MediaMetadata === "undefined") return;
    try {
      ms.metadata = new MediaMetadata({
        title: ep.title,
        artist: ep.feedTitle,
        album: ep.feedTitle,
        artwork: ep.coverUrl ? [{ src: ep.coverUrl }] : [],
      });
    } catch {
      // 忽略
    }
  }

  function ensureAudio(): HTMLAudioElement | null {
    if (typeof Audio === "undefined") return null;
    if (audioEl) return audioEl;
    const el = new Audio();
    el.preload = "metadata";
    el.addEventListener("play", () => {
      playing.value = true;
      loading.value = false;
    });
    el.addEventListener("pause", () => {
      playing.value = false;
      saveNow();
    });
    el.addEventListener("timeupdate", () => {
      position.value = el.currentTime;
      updatePositionState();
      throttledSave();
    });
    el.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(el.duration) && el.duration > 0) duration.value = el.duration;
      if (pendingResume > 0) {
        const target = duration.value > 0 ? Math.min(pendingResume, Math.max(0, duration.value - 1)) : pendingResume;
        pendingResume = 0;
        try {
          el.currentTime = target;
          position.value = target;
        } catch {
          // 忽略不可 seek 的源
        }
      }
    });
    el.addEventListener("ended", () => {
      playing.value = false;
      loading.value = false;
      saveNow(true);
    });
    el.addEventListener("waiting", () => {
      loading.value = true;
    });
    el.addEventListener("canplay", () => {
      loading.value = false;
    });
    el.addEventListener("seeked", () => saveNow());
    el.addEventListener("error", () => {
      if (!current.value) return;
      loading.value = false;
      playing.value = false;
      const code = el.error?.code;
      if (code === 4) {
        error.value = current.value.audioProxy
          ? "代理播放失败,音频地址可能已失效;可刷新订阅或打开原文。"
          : "音频格式或地址无法播放;可在该订阅源菜单启用音频代理后重试。";
      } else {
        error.value = current.value.audioProxy
          ? "代理播放失败,请稍后重试或打开原文。"
          : "音频直连失败;可在该订阅源菜单启用音频代理后重试。";
      }
      canSuggestProxy.value = !current.value.audioProxy;
    });
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", () => saveNow());
    }
    wireMediaSession();
    audioEl = el;
    return el;
  }

  async function resolveUrl(ep: PlayerEpisode): Promise<string> {
    if (!ep.audioUrl) throw new Error("该单集没有音频");
    if (!ep.audioProxy) return ep.audioUrl;
    const res = await api<{ url: string; expiresAt: string }>(`/api/articles/${ep.articleId}/audio-url`);
    return res.url;
  }

  function handlePlayError(e: unknown): void {
    loading.value = false;
    playing.value = false;
    const name = (e as { name?: string } | null)?.name;
    if (name === "NotAllowedError") {
      error.value = "浏览器阻止了自动播放,请再次点击播放。";
      return;
    }
    error.value = "播放失败,请重试。";
  }

  function normalize(source: EpisodeSource | PlayerEpisode): PlayerEpisode {
    return "articleId" in source ? { ...source } : toEpisode(source);
  }

  async function play(source: EpisodeSource | PlayerEpisode): Promise<void> {
    const ep = normalize(source);
    const el = ensureAudio();
    if (!el) return;

    // 同一单集已在当前元素中:直接续播,不重新加载
    if (current.value?.articleId === ep.articleId && loadedId === ep.articleId && el.src) {
      error.value = null;
      try {
        await el.play();
      } catch (e) {
        handlePlayError(e);
      }
      return;
    }

    saveNow();
    const gen = ++generation;
    el.pause();
    loadedId = null;
    current.value = ep;
    error.value = null;
    canSuggestProxy.value = false;
    loading.value = true;
    playing.value = false;
    position.value = 0;
    duration.value = ep.audioDurationSec ?? 0;
    pendingResume = resumePosition(getProgress(ep.articleId));
    syncMetadata();

    try {
      const url = await resolveUrl(ep);
      if (gen !== generation) return;
      loadedId = ep.articleId;
      el.src = url;
      el.playbackRate = playbackRate.value;
      el.load();
      await el.play();
    } catch (e) {
      if (gen !== generation) return;
      loading.value = false;
      playing.value = false;
      if (e instanceof ApiError) {
        error.value = e.message;
        canSuggestProxy.value = false;
      } else if ((e as { name?: string } | null)?.name === "NotAllowedError") {
        error.value = "浏览器阻止了自动播放,请再次点击播放。";
      } else {
        error.value = e instanceof Error ? e.message : "播放失败";
        canSuggestProxy.value = !ep.audioProxy;
      }
    }
  }

  function toggle(): void {
    const ep = current.value;
    if (!ep) return;
    const el = ensureAudio();
    if (!el) return;
    if (!el.src || loadedId !== ep.articleId) {
      void play(ep);
      return;
    }
    if (el.paused) {
      error.value = null;
      void el.play().catch(handlePlayError);
    } else {
      el.pause();
    }
  }

  function pause(): void {
    audioEl?.pause();
  }

  function seek(seconds: number): void {
    const el = audioEl;
    if (!el) return;
    const max = duration.value > 0 ? duration.value : (el.duration || 0);
    const target = Math.min(Math.max(0, seconds), Math.max(0, max));
    try {
      el.currentTime = target;
      position.value = target;
      saveNow();
    } catch {
      // 忽略不可 seek 的源
    }
  }

  function skip(delta: number): void {
    const base = Number.isFinite(audioEl?.currentTime ?? NaN) ? audioEl!.currentTime : position.value;
    seek(base + delta);
  }

  function setRate(rate: number): void {
    playbackRate.value = sanitizeRate(rate);
    if (audioEl) audioEl.playbackRate = playbackRate.value;
    savePlayerPrefs({ playbackRate: playbackRate.value, lastPlayed: lastPlayed.value });
  }

  function close(): void {
    saveNow();
    generation++;
    const el = audioEl;
    if (el) {
      el.pause();
      el.removeAttribute("src");
      try {
        el.load();
      } catch {
        // 忽略
      }
    }
    loadedId = null;
    current.value = null;
    playing.value = false;
    loading.value = false;
    position.value = 0;
    duration.value = 0;
    error.value = null;
    canSuggestProxy.value = false;
    clearMediaSession();
  }

  async function retryWithProxy(): Promise<void> {
    const ep = current.value;
    if (!ep) return;
    try {
      await useFeedsStore().setAudioProxy(ep.feedId, true);
    } catch (e) {
      error.value = e instanceof Error ? e.message : "开启音频代理失败";
      return;
    }
    ep.audioProxy = true;
    loadedId = null;
    const el = audioEl;
    if (el) {
      el.removeAttribute("src");
      try {
        el.load();
      } catch {
        // 忽略
      }
    }
    await play(ep);
  }

  async function restore(): Promise<void> {
    const prefs = loadPlayerPrefs();
    playbackRate.value = prefs.playbackRate;
    lastPlayed.value = prefs.lastPlayed;
    if (!prefs.lastPlayed || !getToken()) return;
    try {
      const detail = await api<ArticleDetail>(`/api/articles/${prefs.lastPlayed.articleId}`);
      if (!detail.audioUrl) return;
      current.value = toEpisode(detail);
      duration.value = detail.audioDurationSec ?? 0;
      position.value = resumePosition(getProgress(detail.id));
    } catch {
      // 单集已删除/令牌失效:静默跳过
    }
  }

  return {
    current,
    playing,
    loading,
    position,
    duration,
    playbackRate,
    error,
    canSuggestProxy,
    lastPlayed,
    hasEpisode,
    play,
    toggle,
    pause,
    seek,
    skip,
    setRate,
    close,
    retryWithProxy,
    restore,
  };
});
