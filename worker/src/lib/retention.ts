import { SETTING_KEYS } from "@readly/shared";
import { getSetting } from "./settings";

export interface RetentionResult {
  deleted: number;
  disabled?: boolean;
}

const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_MAX_BATCHES = 5;

/**
 * 按保留期清理旧文章:只删「已读 + 未收藏 + 未稍后读 + 超过保留期」的文章。
 * 没有状态行的文章一律不删(那是未读)。
 */
export async function cleanupOldArticles(
  db: D1Database,
  opts: { now?: Date; batchSize?: number; maxBatches?: number } = {}
): Promise<RetentionResult> {
  const now = opts.now ?? new Date();
  const batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxBatches = opts.maxBatches ?? DEFAULT_MAX_BATCHES;

  const days = await getSetting<number>(db, SETTING_KEYS.retentionDays, DEFAULT_RETENTION_DAYS);
  if (typeof days !== "number" || !Number.isFinite(days) || days <= 0) return { deleted: 0, disabled: true };

  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  let deleted = 0;

  for (let batch = 0; batch < maxBatches; batch++) {
    // 按发布时间从旧到新扫描(idx_articles_pub 覆盖索引,命中即停),
    // 不用 ORDER BY id:那会退化为整表扫描 + 排序(实测每轮约 16k 行)。
    const rows = await db
      .prepare(
        `SELECT a.id FROM articles a
         JOIN article_states s ON s.article_id = a.id
         WHERE s.is_read = 1 AND s.is_starred = 0 AND s.is_later = 0 AND a.published_at < ?
         ORDER BY a.published_at, a.id LIMIT ?`
      )
      .bind(cutoff, batchSize)
      .all<{ id: number }>();
    if (rows.results.length === 0) break;

    const ids = rows.results.map((r) => r.id);
    const jsonIds = JSON.stringify(ids);
    // 不依赖外键 CASCADE 是否开启:先删状态行,再删文章
    await db.batch([
      db
        .prepare("DELETE FROM article_states WHERE article_id IN (SELECT value FROM json_each(?))")
        .bind(jsonIds),
      db.prepare("DELETE FROM articles WHERE id IN (SELECT value FROM json_each(?))").bind(jsonIds),
    ]);
    deleted += ids.length;
    if (ids.length < batchSize) break;
  }

  return { deleted };
}
