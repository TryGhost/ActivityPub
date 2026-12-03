-- No foreign key: adding one copies the whole posts table. Readers join on
-- quoted.id, so a quote of a hard-deleted post reads as no quote.
ALTER TABLE posts ADD COLUMN quote INT UNSIGNED NULL;
