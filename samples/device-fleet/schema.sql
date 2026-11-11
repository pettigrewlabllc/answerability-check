-- Device fleet sample: the same tables as the CSVs, as DDL only (no rows).
CREATE TABLE crm_organizations (
  organization_id VARCHAR(12) PRIMARY KEY,
  org_name VARCHAR(200) NOT NULL,
  domain VARCHAR(200),
  segment VARCHAR(20),
  country CHAR(2)
);
CREATE TABLE crm_accounts (
  account_id BIGINT PRIMARY KEY,
  organization_id VARCHAR(12) REFERENCES crm_organizations(organization_id),
  plan VARCHAR(20),
  created_at DATE
);
CREATE TABLE crm_contacts (
  contact_id BIGINT PRIMARY KEY,
  account_id BIGINT REFERENCES crm_accounts(account_id),
  email VARCHAR(320),
  role VARCHAR(20)
);
CREATE TABLE consumer_users (
  user_id UUID PRIMARY KEY,
  email VARCHAR(320),
  signup_date DATE,
  country CHAR(2)
);
CREATE TABLE device_telemetry (
  device_guid UUID,
  owner_email VARCHAR(320),
  os VARCHAR(40),
  firmware VARCHAR(20),
  last_seen_at DATE
);
CREATE TABLE support_tickets (
  ticket_id BIGINT PRIMARY KEY,
  account_id BIGINT,
  opened_at DATE,
  priority VARCHAR(10)
);
