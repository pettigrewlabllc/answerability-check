import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { linksFor, verdictsFor } from '../src/core/analyse';
import { buildWorkspace } from '../src/core/workspace';
import { connectSource, redact, sourceKind } from '../src/engine/connect';
import { nodeRunner } from '../src/engine/node';

const dir = mkdtempSync(join(tmpdir(), 'ac-connect-'));

const QUESTION = {
  id: 'q1',
  text: 'Total order amount by region',
  mapping: {
    status: 'confirmed' as const,
    drafted_by: 'person' as const,
    measure: { concept: 'amount', status: 'bound' as const, binding: 'orders.amount', kind: 'sum' as const },
    entities: [],
    filters: [],
    grain: [{ concept: 'region', status: 'bound' as const, binding: 'customers.region' }],
  },
};

async function check(url: string) {
  const db = await nodeRunner();
  const r = await connectSource(db, url);
  const ws = await buildWorkspace(db, r.tables, r.ddl);
  const links = await linksFor(ws, db);
  const [q] = await verdictsFor(ws, [QUESTION], links, db);
  db.close();
  return { r, ws, q };
}

describe('reading from a database', () => {
  it('knows the kind from the URL and hides passwords', () => {
    expect(sourceKind('postgresql://u:p@h/db')).toBe('postgres');
    expect(sourceKind('mysql://u@h/db')).toBe('mysql');
    expect(sourceKind('shop.sqlite')).toBe('sqlite');
    expect(sourceKind('duckdb:/x/shop.duckdb')).toBe('duckdb');
    expect(sourceKind('https://example.com')).toBeNull();
    expect(redact('postgresql://joel:s3cret@db.host:5432/shop')).toBe('postgresql://joel:***@db.host:5432/shop');
    expect(redact('host=db password=s3cret dbname=shop')).toBe('host=db password=*** dbname=shop');
  });

  it('copies a DuckDB file read-only, with its declared keys', async () => {
    const file = join(dir, 'shop.duckdb');
    const w = await nodeRunner();
    await w.run(`ATTACH '${file}' AS shop`);
    await w.run(`USE shop`);
    await w.run(`CREATE TABLE customers (customer_id INTEGER PRIMARY KEY, region VARCHAR)`);
    await w.run(`CREATE TABLE orders (order_id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (customer_id), amount DECIMAL(8,2))`);
    await w.run(`INSERT INTO customers VALUES (1, 'West'), (2, 'East')`);
    await w.run(`INSERT INTO orders VALUES (10, 1, 5.00), (11, 2, 7.50), (12, 1, 1.25)`);
    await w.run(`USE memory`);
    await w.run(`DETACH shop`);
    w.close();
    const { r, ws, q } = await check(`duckdb:${file}`);
    expect(r.tables).toEqual(['customers', 'orders']);
    expect(ws.mode).toBe('both');
    expect(ws.schema.tables.find((t) => t.name === 'orders')!.columns.find((c) => c.name === 'customer_id')!.references).toMatchObject({ table: 'customers', column: 'customer_id' });
    expect(q.verdict!.outcome).toBe('answerable');
  });

  it('reads a SQLite file', async () => {
    const file = join(dir, 'shop.sqlite');
    try {
      execFileSync('sqlite3', [
        file,
        `CREATE TABLE customers (customer_id INTEGER PRIMARY KEY, region TEXT);
         CREATE TABLE orders (order_id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(customer_id), amount REAL);
         INSERT INTO customers VALUES (1,'West'),(2,'East');
         INSERT INTO orders VALUES (10,1,5.0),(11,2,7.5),(12,1,1.25);`,
      ]);
    } catch {
      return; // no sqlite3 on this machine
    }
    const { r, q } = await check(file);
    expect(r.tables).toEqual(['customers', 'orders']);
    expect(q.verdict!.outcome).toBe('answerable');
  });

  it('says what it is when it cannot connect, without the password', async () => {
    const db = await nodeRunner();
    await expect(connectSource(db, 'https://nope')).rejects.toThrow(/can't tell what database/);
    await expect(connectSource(db, `duckdb:${join(dir, 'missing', 'x.duckdb')}`)).rejects.toThrow(/couldn't connect/);
    db.close();
  });
});
