import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearProgress,
  getProgress,
  loadPlayerPrefs,
  resumePosition,
  sanitizeRate,
  savePlayerPrefs,
  saveProgress,
} from "@/modules/audio-progress";

const PREFS_KEY = "readly:player:v1";
const PROGRESS_KEY = "readly:podcast-progress:v1";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("单集进度", () => {
  it("未存过返回 null;保存后可读回并带时间戳", () => {
    expect(getProgress(1)).toBeNull();
    saveProgress(1, { position: 42.5, duration: 600, completed: false });
    const snap = getProgress(1)!;
    expect(snap.position).toBe(42.5);
    expect(snap.duration).toBe(600);
    expect(snap.completed).toBe(false);
    expect(Number.isNaN(Date.parse(snap.updatedAt))).toBe(false);
  });

  it("clearProgress 删除单条,不影响其它单集", () => {
    saveProgress(1, { position: 1, duration: null, completed: false });
    saveProgress(2, { position: 2, duration: null, completed: false });
    clearProgress(1);
    expect(getProgress(1)).toBeNull();
    expect(getProgress(2)!.position).toBe(2);
  });

  it("损坏的 JSON 与非法条目被静默忽略", () => {
    localStorage.setItem(PROGRESS_KEY, "{not json");
    expect(getProgress(1)).toBeNull();

    localStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({
        "1": { position: -5, duration: 100, completed: false, updatedAt: "2025-01-01T00:00:00.000Z" },
        "2": { position: 10, duration: "bad", completed: false, updatedAt: "2025-01-01T00:00:00.000Z" },
        "3": "nope",
      })
    );
    expect(getProgress(1)).toBeNull(); // 负位置丢弃
    expect(getProgress(2)).toMatchObject({ position: 10, duration: null });
    expect(getProgress(3)).toBeNull();
  });

  it("resumePosition:完成从头、无快照从头、未完成恢复并钳制到结尾前 2 秒", () => {
    expect(resumePosition(null)).toBe(0);
    expect(resumePosition({ position: 50, duration: 100, completed: true, updatedAt: "" })).toBe(0);
    expect(resumePosition({ position: 50, duration: 100, completed: false, updatedAt: "" })).toBe(50);
    expect(resumePosition({ position: 99, duration: 100, completed: false, updatedAt: "" })).toBe(98);
    expect(resumePosition({ position: 50, duration: null, completed: false, updatedAt: "" })).toBe(50);
  });

  it("最多保留 500 条,按最旧时间淘汰", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    for (let i = 0; i < 505; i++) {
      saveProgress(i, { position: i, duration: null, completed: false });
      vi.advanceTimersByTime(1000);
    }
    const raw = JSON.parse(localStorage.getItem(PROGRESS_KEY)!) as Record<string, unknown>;
    expect(Object.keys(raw)).toHaveLength(500);
    expect(getProgress(0)).toBeNull();
    expect(getProgress(4)).toBeNull();
    expect(getProgress(5)).not.toBeNull();
    expect(getProgress(504)!.position).toBe(504);
  });
});

describe("播放器偏好", () => {
  it("默认倍速 1、无最近播放", () => {
    expect(loadPlayerPrefs()).toEqual({ playbackRate: 1, lastPlayed: null });
  });

  it("保存/读回倍速与最近播放快照", () => {
    const lastPlayed = {
      articleId: 7,
      title: "单集",
      feedTitle: "节目",
      coverUrl: null,
      position: 12,
      duration: 300,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    savePlayerPrefs({ playbackRate: 1.5, lastPlayed });
    expect(loadPlayerPrefs()).toEqual({ playbackRate: 1.5, lastPlayed });
  });

  it("倍速越界/非数值被钳制;存储中的非法字段回落默认", () => {
    expect(sanitizeRate(9)).toBe(3);
    expect(sanitizeRate(0.1)).toBe(0.5);
    expect(sanitizeRate(Number.NaN)).toBe(1);
    expect(sanitizeRate("1.5")).toBe(1);
    expect(sanitizeRate(1.333)).toBe(1.33);

    localStorage.setItem(PREFS_KEY, JSON.stringify({ playbackRate: 99, lastPlayed: { articleId: "x", title: 1 } }));
    expect(loadPlayerPrefs()).toEqual({ playbackRate: 3, lastPlayed: null });
  });

  it("localStorage 不可写时静默降级(不抛错)", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => saveProgress(1, { position: 1, duration: null, completed: false })).not.toThrow();
    expect(() => savePlayerPrefs({ playbackRate: 1, lastPlayed: null })).not.toThrow();
    spy.mockRestore();
  });
});
