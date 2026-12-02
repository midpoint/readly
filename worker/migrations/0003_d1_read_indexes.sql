CREATE INDEX idx_states_read    ON article_states(article_id) WHERE is_read = 1;
CREATE INDEX idx_states_starred ON article_states(article_id) WHERE is_starred = 1;
CREATE INDEX idx_states_later   ON article_states(article_id) WHERE is_later = 1;