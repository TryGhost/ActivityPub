CREATE INDEX idx_outboxes_account_published_id
    ON outboxes (account_id, published_at DESC, id DESC);
