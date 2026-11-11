// Generates the synthetic "device fleet" sample: the PRD's own scenario, where telemetry
// and the CRM share nothing but an email field. Seeded, so the files are identical every run.
// Usage: tsx scripts/make-device-fleet.ts

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(import.meta.dirname, '..', 'samples', 'device-fleet');
mkdirSync(OUT, { recursive: true });

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261109);
const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
const pad = (n: number, w: number) => String(n).padStart(w, '0');
const day = (start: Date, spanDays: number) => {
  const d = new Date(start.getTime() + Math.floor(rand() * spanDays) * 86400000);
  return d.toISOString().slice(0, 10);
};
const csv = (rows: Record<string, string | number>[]) => {
  const cols = Object.keys(rows[0]);
  const esc = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
};

const FIRST = ['ana', 'ben', 'cara', 'dev', 'eli', 'fay', 'gus', 'hana', 'ivan', 'jo', 'kai', 'lena', 'mo', 'nia', 'omar', 'pia', 'quinn', 'ravi', 'sam', 'tess'];
const LAST = ['smith', 'garcia', 'chen', 'patel', 'okafor', 'nguyen', 'kim', 'lopez', 'brown', 'silva', 'muller', 'haddad', 'sato', 'reyes', 'olsen'];
const WORDS = ['north', 'blue', 'summit', 'harbor', 'pine', 'atlas', 'quarry', 'beacon', 'river', 'cedar', 'ember', 'falcon', 'granite', 'iron', 'juniper'];
const COUNTRIES = ['US', 'US', 'US', 'CA', 'GB', 'DE', 'AU', 'MX'];

// 120 organisations
const orgs = Array.from({ length: 120 }, (_, i) => {
  const name = `${pick(WORDS)} ${pick(WORDS)} ${pick(['labs', 'group', 'logistics', 'health', 'foods', 'systems'])}`;
  return {
    organization_id: `ORG-${pad(i + 1, 4)}`,
    org_name: name.replace(/\b\w/g, (c) => c.toUpperCase()),
    domain: `${name.split(' ').slice(0, 2).join('')}${i}.com`,
    segment: i < 45 ? 'enterprise' : 'smb',
    country: pick(COUNTRIES),
  };
});

// 400 accounts (billing accounts at those orgs)
const accounts = Array.from({ length: 400 }, (_, i) => {
  const org = orgs[Math.floor(rand() * orgs.length)];
  return {
    account_id: 10001 + i,
    organization_id: org.organization_id,
    plan: pick(['team', 'business', 'enterprise']),
    created_at: day(new Date('2023-01-01'), 900),
    domain: org.domain,
  };
});

// Contacts: 1 to 3 people per account. Some people are contacts on two accounts,
// so email is not unique here, which is exactly why matching on it is an identity problem.
const contacts: { contact_id: number; account_id: number; email: string; role: string }[] = [];
for (const a of accounts) {
  const n = 1 + Math.floor(rand() * 3);
  for (let k = 0; k < n; k++) {
    contacts.push({
      contact_id: 70001 + contacts.length,
      account_id: a.account_id,
      email: `${pick(FIRST)}.${pick(LAST)}${contacts.length}@${a.domain}`,
      role: pick(['admin', 'billing', 'user', 'user']),
    });
  }
}
for (let k = 0; k < 90; k++) {
  const src = contacts[Math.floor(rand() * contacts.length)];
  const other = accounts[Math.floor(rand() * accounts.length)];
  contacts.push({ contact_id: 70001 + contacts.length, account_id: other.account_id, email: src.email, role: 'user' });
}

// 2,000 consumer users
const consumers = Array.from({ length: 2000 }, (_, i) => ({
  user_id: uuid(),
  email: `${pick(FIRST)}${pick(LAST)}${i}@${pick(['gmail.com', 'outlook.com', 'icloud.com', 'yahoo.com'])}`,
  signup_date: day(new Date('2022-06-01'), 1200),
  country: pick(COUNTRIES),
}));

// 6,000 devices. Telemetry has no account or organisation id, only the owner's email as typed on the device.
const devices = Array.from({ length: 6000 }, () => {
  const r = rand();
  let owner: string;
  if (r < 0.42) {
    // business device: the account email, sometimes typed in mixed case
    const a = contacts[Math.floor(rand() * contacts.length)];
    owner = rand() < 0.18 ? a.email.replace(/^\w/, (c) => c.toUpperCase()) : a.email;
    if (rand() < 0.08) owner = ` ${owner}`; // stray whitespace from a form
  } else if (r < 0.55) {
    // business device registered to someone's personal address: matches nothing in the CRM
    owner = `${pick(FIRST)}.${pick(LAST)}${Math.floor(rand() * 9000)}@${pick(['gmail.com', 'outlook.com'])}`;
  } else {
    owner = consumers[Math.floor(rand() * consumers.length)].email;
  }
  return {
    device_guid: uuid(),
    owner_email: owner,
    os: pick(['android 14', 'android 15', 'ios 18', 'ios 19', 'windows 11']),
    firmware: `${pick(['3.1', '3.2', '4.0'])}.${Math.floor(rand() * 10)}`,
    last_seen_at: day(new Date('2026-07-01'), 130),
  };
});

// Support tickets use the helpdesk's own account ids. Same column name as the CRM, different id space.
const tickets = Array.from({ length: 900 }, (_, i) => ({
  ticket_id: 500001 + i,
  account_id: 880001 + Math.floor(rand() * 350),
  opened_at: day(new Date('2026-01-01'), 300),
  priority: pick(['low', 'normal', 'normal', 'high']),
}));

writeFileSync(join(OUT, 'crm_organizations.csv'), csv(orgs));
writeFileSync(join(OUT, 'crm_accounts.csv'), csv(accounts.map(({ domain: _d, ...a }) => a)));
writeFileSync(join(OUT, 'crm_contacts.csv'), csv(contacts));
writeFileSync(join(OUT, 'consumer_users.csv'), csv(consumers));
writeFileSync(join(OUT, 'device_telemetry.csv'), csv(devices));
writeFileSync(join(OUT, 'support_tickets.csv'), csv(tickets));

writeFileSync(
  join(OUT, 'schema.sql'),
  `-- Device fleet sample: the same tables as the CSVs, as DDL only (no rows).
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
`,
);
console.log('wrote', OUT);
