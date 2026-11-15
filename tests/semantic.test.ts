import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linksFor, verdictsFor } from '../src/core/analyse';
import { checkRelationships, isSemanticYaml, readSemanticModels, semanticAsDdl } from '../src/core/semantic';
import { buildWorkspace } from '../src/core/workspace';
import { nodeRunner } from '../src/engine/node';

// The shape dbt's jaffle shop uses: entities with types, an expr for a renamed column.
const YAML = `
semantic_models:
  - name: customers
    model: ref('customers')
    entities:
      - name: customer
        type: primary
        expr: customer_id
  - name: orders
    model: ref('orders')
    entities:
      - name: order_id
        type: primary
      - name: customer
        type: foreign
        expr: customer_id
      - name: store
        type: foreign
        expr: store_id
  - name: stores
    node_relation:
      alias: stores
      schema_name: main
    entities:
      - name: store
        type: unique
        expr: store_id
  - name: returns
    model: ref("jaffle", "returns")
    entities:
      - name: customer
        type: foreign
        expr: customer_id
  - name: loyalty
    model: ref('loyalty_history')
    entities:
      - name: member
        type: natural
        expr: customer_id
  - name: broken
    model: ref('orders')
    entities:
      - name: weird
        type: foreign
        expr: "coalesce(customer_id, 0)"
`;

let db: Awaited<ReturnType<typeof nodeRunner>>;
beforeAll(async () => {
  db = await nodeRunner();
  // customers: declared primary, but 3 customers appear twice
  await db.run(`CREATE TABLE customers AS SELECT CAST(i AS VARCHAR) AS customer_id, 'r' || (i % 3) AS region FROM range(1, 21) t(i) UNION ALL SELECT CAST(i AS VARCHAR), 'dup' FROM range(1, 4) t(i)`);
  // orders: every customer_id is a real customer; 40% of store_ids are unknown
  await db.run(`CREATE TABLE orders AS SELECT CAST(i AS VARCHAR) AS order_id, CAST(((i - 1) % 20) + 1 AS VARCHAR) AS customer_id, CAST(CASE WHEN i % 5 < 2 THEN 900 + i ELSE (i % 4) + 1 END AS VARCHAR) AS store_id, CAST(i AS VARCHAR) AS amount FROM range(1, 51) t(i)`);
  await db.run(`CREATE TABLE stores AS SELECT CAST(i AS VARCHAR) AS store_id, 's' || i AS name FROM range(1, 5) t(i)`);
});
afterAll(() => db.close());

describe('reading dbt semantic models', () => {
  it('finds models, tables, entity columns and the joins they declare', () => {
    expect(isSemanticYaml(YAML)).toBe(true);
    expect(isSemanticYaml('questions:\n  - id: q1\n')).toBe(false);
    const r = readSemanticModels(YAML);
    expect(r.models.map((m) => [m.name, m.table])).toEqual([
      ['customers', 'customers'],
      ['orders', 'orders'],
      ['stores', 'stores'],
      ['returns', 'returns'],
      ['loyalty', 'loyalty_history'],
      ['broken', 'orders'],
    ]);
    const rel = r.relationships.map((x) => `${x.many.table}.${x.many.column} -> ${x.one.table}.${x.one.column} ${x.declared}`);
    expect(rel).toContain('orders.customer_id -> customers.customer_id many-to-one');
    expect(rel).toContain('orders.store_id -> stores.store_id many-to-one');
    expect(rel).toContain('returns.customer_id -> customers.customer_id many-to-one');
    // orders and returns are both foreign on customer: MetricFlow won't join them directly
    expect(r.refused).toContainEqual({ entity: 'customer', a: 'orders', b: 'returns', why: 'foreign to foreign' });
    expect(r.problems.join(' ')).toContain('SQL expression');
  });

  it('turns them into declared keys', async () => {
    const ws = await buildWorkspace(undefined, [], semanticAsDdl(readSemanticModels(YAML)));
    const col = (t: string, c: string) => ws.schema.tables.find((x) => x.name === t)!.columns.find((x) => x.name === c)!;
    expect(col('customers', 'customer_id').pk).toBe(true);
    expect(col('orders', 'customer_id').references).toMatchObject({ table: 'customers', column: 'customer_id' });
  });
});

describe('checking each declaration against the data', () => {
  it('names duplicate keys on the declared one side, leaks, and what is missing', async () => {
    const checks = await checkRelationships(db, readSemanticModels(YAML), ['customers', 'orders', 'stores']);
    const by = (many: string, one: string) => checks.find((c) => c.many.table === many && c.one.table === one && c.many.column !== 'weird')!;
    const cust = by('orders', 'customers');
    expect(cust.status).toBe('duplicates');
    expect(cust.duplicateKeys).toBe(3);
    expect(cust.detail).toContain('3 duplicate keys');
    const store = by('orders', 'stores');
    expect(store.status).toBe('leaks');
    expect(store.matched).toBeCloseTo(0.6, 2);
    expect(by('returns', 'customers').status).toBe('not_checked');
  });

  it('a relationship that holds says so', async () => {
    await db.run(`CREATE TABLE clean_customers AS SELECT DISTINCT customer_id, min(region) AS region FROM customers GROUP BY 1`);
    const yaml = YAML.replace("ref('customers')", "ref('clean_customers')");
    const checks = await checkRelationships(db, readSemanticModels(yaml), ['clean_customers', 'orders', 'stores']);
    const c = checks.find((x) => x.one.table === 'clean_customers' && x.many.table === 'orders')!;
    expect(c.status).toBe('holds');
  });

  it('a declared primary key with duplicates still gets a fan-out warning in the verdict: the data wins', async () => {
    const read = readSemanticModels(YAML);
    const ws = await buildWorkspace(db, ['customers', 'orders', 'stores'], semanticAsDdl(read));
    const q = {
      id: 'q1',
      text: 'total order amount by region',
      mapping: {
        status: 'confirmed' as const,
        drafted_by: 'person' as const,
        measure: { concept: 'amount', status: 'bound' as const, binding: 'orders.amount', kind: 'sum' as const },
        entities: [],
        filters: [],
        grain: [{ concept: 'region', status: 'bound' as const, binding: 'customers.region' }],
      },
    };
    const [out] = await verdictsFor(ws, [q], await linksFor(ws, db), db);
    expect(out.verdict!.outcome).toBe('partly');
    expect(out.verdict!.reasons.map((r) => r.code)).toContain('FANOUT');
  });
});
