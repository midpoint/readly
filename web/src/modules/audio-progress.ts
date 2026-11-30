const PREFS_KEY = "readly:player:v1";
const PROGRESS_KEY = "readly:podcast-progress:v1";
const MAX_ENTRIES = 500;
const MIN_RATE = 0.5;
const MAX_RATE = 3;

export interface ProgressSnapshot {
  position: number;
  duration: number | null;
  completed: boolean;
  updatedAt: string;
}

export interface LastPlayedSnapshot {
  articleId: number;
  title: string;
  feedTitle: string;
  coverUrl: string | null;
  position: number;
  duration: number | null;
  updatedAt: string;
}

export interface PlayerPrefs {
  playbackRate: number;
  lastPlayed: LastPlayedSnapshot | null;
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 配额或隐私模式:静默降级,不影响播放
  }
}

function sanitizeSnapshot(raw: unknown): ProgressSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.position !== "number" || !Number.isFinite(o.position) || o.position < 0) return null;
  return {
    position: o.position,
    duration: typeof o.duration === "number" && Number.isFinite(o.duration) && o.duration > 0 ? o.duration : null,
    completed: o.completed === true,
    updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : new Date(0).toISOString(),
  };
}

function loadAllProgress(): Record<string, ProgressSnapshot> {
  const raw = readJson(PROGRESS_KEY);
  if (typeof raw !== "object" || raw === null) return {};
  const out: Record<string, ProgressSnapshot> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const snapshot = sanitizeSnapshot(value);
    if (snapshot) out[key] = snapshot;
  }
  return out;
}

function prune(entries: Record<string, ProgressSnapshot>): Record<string, ProgressSnapshot> {
  const keys = Object.keys(entries);
  if (keys.length <= MAX_ENTRIES) return entries;
  keys
    .sort((a, b) => (entries[a]!.updatedAt < entries[b]!.updatedAt ? -1 : 1))
    .slice(0, keys.length - MAX_ENTRIES)
    .forEach((key) => delete entries[key]);
  return entries;
}

export function getProgress(articleId: number): ProgressSnapshot | null {
  return loadAllProgress()[String(articleId)] ?? null;
}

export function saveProgress(articleId: number, snapshot: Omit<ProgressSnapshot, "updatedAt">): void {
  const all = loadAllProgress();
  all[String(articleId)] = {
    position: Math.max(0, snapshot.position),
    duration: snapshot.duration,
    completed: snapshot.completed,
    updatedAt: new Date().toISOString(),
  };
  writeJson(PROGRESS_KEY, prune(all));
}

export function clearProgress(articleId: number): void {
  const all = loadAllProgress();
  delete all[String(articleId)];
  writeJson(PROGRESS_KEY, all);
}

/** 已完成从头播放;未完成则恢复到上次位置(duration 已知时钳制到结尾前 2 秒)。 */
export function resumePosition(snapshot: ProgressSnapshot | null): number {
  if (!snapshot || snapshot.completed) return 0;
  if (snapshot.duration && snapshot.duration > 0) {
    return Math.min(snapshot.position, Math.max(0, snapshot.duration - 2));
  }
  return snapshot.position;
}

export function sanitizeRate(rate: unknown): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return 1;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, Math.round(rate * 100) / 100));
}

export function loadPlayerPrefs(): PlayerPrefs {
  const raw = readJson(PREFS_KEY);
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const last = o.lastPlayed;
  let lastPlayed: LastPlayedSnapshot | null = null;
  if (typeof last === "object" && last !== null) {
    const l = last as Record<string, unknown>;
    if (
      typeof l.articleId === "number" &&
      Number.isSafeInteger(l.articleId) &&
      typeof l.title === "string" &&
      typeof l.feedTitle === "string"
    ) {
      lastPlayed = {
        articleId: l.articleId,
        title: l.title,
        feedTitle: l.feedTitle,
        coverUrl: typeof l.coverUrl === "string" ? l.coverUrl : null,
        position: typeof l.position === "number" && Number.isFinite(l.position) ? l.position : 0,
        duration: typeof l.duration === "number" && Number.isFinite(l.duration) ? l.duration : null,
        updatedAt: typeof l.updatedAt === "string" ? l.updatedAt : new Date(0).toISOString(),
      };
    }
  }
  return { playbackRate: sanitizeRate(o.playbackRate), lastPlayed };
}

export function savePlayerPrefs(prefs: PlayerPrefs): void {
  writeJson(PREFS_KEY, { playbackRate: sanitizeRate(prefs.playbackRate), lastPlayed: prefs.lastPlayed });
}
