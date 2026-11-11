CREATE TABLE app_sessions (session_id VARCHAR(36) PRIMARY KEY, user_email VARCHAR(320), started_at TIMESTAMP, platform VARCHAR(20));
CREATE TABLE billing_subscribers (subscriber_id BIGINT PRIMARY KEY, billing_email VARCHAR(320), plan VARCHAR(20), mrr NUMERIC(10,2));
