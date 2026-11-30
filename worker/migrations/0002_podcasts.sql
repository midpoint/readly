ALTER TABLE articles ADD COLUMN audio_url TEXT;
ALTER TABLE articles ADD COLUMN audio_type TEXT;
ALTER TABLE articles ADD COLUMN audio_duration_sec INTEGER;
ALTER TABLE articles ADD COLUMN episode_number INTEGER;
ALTER TABLE articles ADD COLUMN season_number INTEGER;

ALTER TABLE feeds ADD COLUMN author TEXT;
ALTER TABLE feeds ADD COLUMN audio_proxy INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_articles_audio_feed
  ON articles(feed_id, published_at DESC, id DESC)
  WHERE audio_url IS NOT NULL;

-- 一次性回填历史单集:清除条件请求验证器,使下一次抓取走完整解析,
-- 从而为已入库的旧单集补齐音频字段。后续仍由 refreshDueFeeds 分批执行。
UPDATE feeds SET last_etag = NULL, last_modified = NULL, next_refresh_at = NULL;
