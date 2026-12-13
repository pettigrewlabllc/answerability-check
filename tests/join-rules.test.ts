// Join rules, checked against the entity joins dbt MetricFlow allows and refuses
// (metricflow_semantics/model/semantics/semantic_model_join_evaluator.py, _VALID_ENTITY_JOINS and
// _INVALID_ENTITY_JOINS, Apache-2.0). MetricFlow decides from the entity types it is told; this
// tool reaches the same answers from the data (and from declared keys when there is no data).
//
// MetricFlow            here
// foreign -> primary    allowed            answerable (data) / looks answerable (definitions)
// foreign -> unique     allowed            the same
// primary -> unique     allowed            the same
// natural -> primary    allowed            the same
// primary -> foreign    refused            partly: FANOUT for count/sum/avg (counted more than once)
// unique  -> foreign    refused            the same
// foreign -> foreign    refused            partly: MANY_TO_MANY or FANOUT, never answerable
// natural -> natural    refused            the same
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linksFor, verdictsFor } from '../src/core/analyse';
import type { Mapping, MeasureKind } from '../src/core/mapping';
import { buildWorkspace } from '../src/core/workspace';
import { nodeRunner } from '../src/engine/node';

const n = (k: number) => Array.from({ length: k }, (_, i) => i + 1);
const TABLES: Record<string, string> = {
  // primary: one row per customer
  customers: `SELECT CAST(i AS VARCHAR) AS customer_id, CASE WHEN i % 2 = 0 THEN 'West' ELSE 'East' END AS region FROM range(1, 21) t(i)`,
  // unique: one row per customer, a different table
  profiles: `SELECT CAST(i AS VARCHAR) AS customer_id, CASE WHEN i % 3 = 0 THEN 'gold' ELSE 'basic' END AS tier, CAST(i * 100 AS VARCHAR) AS credit_limit FROM range(1, 21) t(i)`,
  // foreign: three orders per customer
  orders: `SELECT CAST(i AS VARCHAR) AS order_id, CAST(((i - 1) % 20) + 1 AS VARCHAR) AS customer_id, CAST(i * 7 AS VARCHAR) AS amount, CASE WHEN i % 2 = 0 THEN 'web' ELSE 'store' END AS channel FROM range(1, 61) t(i)`,
  // foreign: a second child of customers
  returns: `SELECT CAST(i AS VARCHAR) AS return_id, CAST(((i - 1) % 20) + 1 AS VARCHAR) AS customer_id, CASE WHEN i % 2 = 0 THEN 'damaged' ELSE 'late' END AS reason FROM range(1, 41) t(i)`,
  // natural: history tables keyed by customer, several rows each (validity windows)
  plan_history: `SELECT CAST(((i - 1) % 20) + 1 AS VARCHAR) AS customer_id, CASE WHEN i % 2 = 0 THEN 'pro' ELSE 'free' END AS plan, CAST(i AS VARCHAR) AS seats FROM range(1, 61) t(i)`,
  price_history: `SELECT CAST(((i - 1) % 20) + 1 AS VARCHAR) AS customer_id, CAST(i * 3 AS VARCHAR) AS price FROM range(1, 41) t(i)`,
};
const DDL = `
CREATE TABLE customers (customer_id INT PRIMARY KEY, region TEXT);
CREATE TABLE profiles (customer_id INT UNIQUE REFERENCES customers(customer_id), tier TEXT, credit_limit INT);
CREATE TABLE orders (order_id INT PRIMARY KEY, customer_id INT REFERENCES customers(customer_id), amount INT, channel TEXT);
CREATE TABLE returns (return_id INT PRIMARY KEY, customer_id INT REFERENCES customers(customer_id), reason TEXT);
CREATE TABLE plan_history (customer_id INT REFERENCES customers(customer_id), plan TEXT, seats INT);
CREATE TABLE price_history (customer_id INT REFERENCES customers(customer_id), price INT);
`;

function q(id: string, measure: string, kind: MeasureKind, grain: string) {
  const mapping: Mapping = {
    status: 'confirmed',
    drafted_by: 'person',
    measure: { concept: 'm', status: 'bound', binding: measure, kind },
    entities: [],
    filters: [],
    grain: [{ concept: 'g', status: 'bound', binding: grain }],
  };
  return { id, text: id, mapping };
}

// [name, MetricFlow says, measure, kind, grain]
const CASES: [string, 'allowed' | 'refused', string, MeasureKind, string][] = [
  ['foreign -> primary', 'allowed', 'orders.amount', 'sum', 'customers.region'],
  ['foreign -> unique', 'allowed', 'orders.amount', 'sum', 'profiles.tier'],
  ['primary -> unique', 'allowed', 'customers.customer_id', 'count', 'profiles.tier'],
  ['natural -> primary', 'allowed', 'plan_history.seats', 'sum', 'customers.region'],
  ['primary -> foreign', 'refused', 'customers.customer_id', 'count', 'orders.channel'],
  ['unique -> foreign', 'refused', 'profiles.credit_limit', 'sum', 'orders.channel'],
  ['foreign -> foreign', 'refused', 'orders.amount', 'sum', 'returns.reason'],
  ['natural -> natural', 'refused', 'price_history.price', 'sum', 'plan_history.plan'],
];
const REFUSED_REASONS = ['FANOUT', 'MANY_TO_MANY'];

let db: Awaited<ReturnType<typeof nodeRunner>>;
beforeAll(async () => {
  db = await nodeRunner();
  for (const [t, sql] of Object.entries(TABLES)) await db.run(`CREATE TABLE ${t} AS ${sql}`);
});
afterAll(() => db.close());

describe('joins MetricFlow allows or refuses, from the data', () => {
  for (const [name, mf, measure, kind, grain] of CASES) {
    it(`${name} (${mf})`, async () => {
      const ws = await buildWorkspace(db, Object.keys(TABLES));
      const [out] = await verdictsFor(ws, [q(name, measure, kind, grain)], await linksFor(ws, db), db);
      const codes = out.verdict!.reasons.map((r) => r.code);
      if (mf === 'allowed') {
        expect(out.verdict!.outcome, codes.join(',')).toBe('answerable');
      } else {
        expect(out.verdict!.outcome, codes.join(',')).toBe('partly');
        expect(codes.some((c) => REFUSED_REASONS.includes(c)), codes.join(',')).toBe(true);
      }
    });
  }
});

describe('the same joins, from declared keys alone', () => {
  for (const [name, mf, measure, kind, grain] of CASES) {
    it(`${name} (${mf})`, async () => {
      const ws = await buildWorkspace(undefined, [], DDL);
      const [out] = await verdictsFor(ws, [q(name, measure, kind, grain)], await linksFor(ws, undefined), undefined);
      const codes = out.verdict!.reasons.map((r) => r.code);
      if (mf === 'allowed') expect(out.verdict!.outcome, codes.join(',')).toBe('answerable_unverified');
      else {
        expect(out.verdict!.outcome, codes.join(',')).toBe('partly');
        expect(codes.some((c) => REFUSED_REASONS.includes(c)), codes.join(',')).toBe(true);
      }
    });
  }
});

describe('where this tool and a semantic layer part ways', () => {
  it('counting distinct keys through a one-to-many join is fine (no double count), so it is not flagged', async () => {
    const ws = await buildWorkspace(db, Object.keys(TABLES));
    const [out] = await verdictsFor(ws, [q('distinct', 'customers.customer_id', 'count_distinct', 'orders.channel')], await linksFor(ws, db), db);
    expect(out.verdict!.outcome).toBe('answerable');
  });
  it('a key declared unique that is not unique in the data is caught: the data wins', async () => {
    // profiles says customer_id is UNIQUE; here every customer appears twice.
    const d2 = await nodeRunner();
    await d2.run(`CREATE TABLE orders AS ${TABLES.orders}`);
    await d2.run(`CREATE TABLE profiles AS SELECT * FROM (${TABLES.profiles}) UNION ALL SELECT * FROM (${TABLES.profiles})`);
    const ws = await buildWorkspace(d2, ['orders', 'profiles'], DDL);
    const [out] = await verdictsFor(ws, [q('dupes', 'orders.amount', 'sum', 'profiles.tier')], await linksFor(ws, d2), d2);
    d2.close();
    expect(out.verdict!.outcome).not.toBe('answerable');
    expect(out.verdict!.reasons.map((r) => r.code)).toContain('FANOUT');
  });
});

// keep n() referenced for readers who extend the fixtures
void n;

describe('long paths', () => {
  it('a path of 3+ links gets a caution, and the verdict stays the same', async () => {
    const ws = await buildWorkspace(
      undefined,
      [],
      `CREATE TABLE a (a_id INT PRIMARY KEY, b_id INT REFERENCES b(b_id), x INT);
       CREATE TABLE b (b_id INT PRIMARY KEY, c_id INT REFERENCES c(c_id));
       CREATE TABLE c (c_id INT PRIMARY KEY, d_id INT REFERENCES d(d_id));
       CREATE TABLE d (d_id INT PRIMARY KEY, label TEXT);`,
    );
    const links = await linksFor(ws, undefined);
    const [long] = await verdictsFor(ws, [q('long', 'a.x', 'sum', 'd.label')], links, undefined);
    expect(long.verdict!.outcome).toBe('answerable_unverified');
    expect(long.verdict!.reasons.find((r) => r.code === 'LONG_PATH')?.outcome).toBe('info');
    const [short] = await verdictsFor(ws, [q('short', 'a.x', 'sum', 'c.c_id')], links, undefined);
    expect(short.verdict!.reasons.map((r) => r.code)).not.toContain('LONG_PATH');
  });
});
