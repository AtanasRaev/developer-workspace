CREATE INDEX CONCURRENTLY "User_email_prefix_idx" ON "User" (lower("email") text_pattern_ops);
