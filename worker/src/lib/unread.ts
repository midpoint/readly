// 未读计数的唯一一次全表遍历:每源未读 = 该源下 COALESCE(is_read,0)=0 的文章数。
// 计划:SCAN articles USING COVERING INDEX idx_articles_feed + PK 探测 article_states,
// 每篇文章只探测一次主键。总量与分类计数都由该结果派生,避免对 articles 重复整表扫描。
//
// 实测(20k 文章 / 30 源 / 90% 已读):单次遍历约 40k 行读取;
// 「总数 - 已读」的减法写法需要额外一次 18k 行的 states→articles 连接,反而更贵,
// 因此保留单次遍历 + JS 派生。
export function perFeedUnreadCounts(db: D1Database): Promise<D1Result<{ feed_id: number; c: number }>> {
  return db
    .prepare(
      `SELECT a.feed_id, COUNT(*) c FROM articles a
       LEFT JOIN article_states s ON s.article_id = a.id
       WHERE COALESCE(s.is_read, 0) = 0
       GROUP BY a.feed_id`
    )
    .all<{ feed_id: number; c: number }>();
}

export interface FeedInfo {
  id: number;
  category_id: number | null;
}

// feeds 是小表:按 sort_order, id 取全量(id→分类映射 + greader 的源顺序)
export function listFeeds(db: D1Database): Promise<D1Result<FeedInfo & { sort_order: number }>> {
  return db
    .prepare("SELECT id, category_id, sort_order FROM feeds ORDER BY sort_order, id")
    .all<FeedInfo & { sort_order: number }>();
}