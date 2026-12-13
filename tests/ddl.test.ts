import { describe, it, expect } from 'vitest';
import { parseDdl } from '../src/core/ddl';

describe('parseDdl', () => {
  it('reads Postgres DDL with inline and table constraints', () => {
    const r = parseDdl(`
      -- organizations
      CREATE TABLE public.crm_organizations (
        organization_id uuid PRIMARY KEY,
        org_name varchar(200) NOT NULL,
        segment text
      );
      CREATE TABLE IF NOT EXISTS "crm_accounts" (
        account_id bigint,
        organization_id uuid REFERENCES crm_organizations(organization_id),
        created_at timestamp with time zone,
        amount numeric(10,2),
        price double precision,
        CONSTRAINT pk PRIMARY KEY (account_id)
      );
    `);
    expect(r.problems).toEqual([]);
    expect(r.tables.map((t) => t.name)).toEqual(['crm_organizations', 'crm_accounts']);
    const acc = r.tables[1];
    expect(acc.columns.find((c) => c.name === 'account_id')).toMatchObject({ pk: true, unique: true, type: 'int' });
    expect(acc.columns.find((c) => c.name === 'organization_id')?.references).toEqual({ table: 'crm_organizations', column: 'organization_id' });
    expect(acc.columns.find((c) => c.name === 'created_at')).toMatchObject({ type: 'timestamp', rawType: 'timestamp with time zone' });
    expect(acc.columns.find((c) => c.name === 'amount')?.type).toBe('decimal');
    expect(acc.columns.find((c) => c.name === 'price')).toMatchObject({ type: 'decimal', rawType: 'double precision' });
  });

  it('reads Snowflake types and composite keys', () => {
    const r = parseDdl(`create or replace transient table DB.RAW."Device Telemetry" (
      DEVICE_GUID VARCHAR(36) NOT NULL COMMENT 'guid, with comma',
      OWNER_EMAIL STRING,
      SEEN TIMESTAMP_NTZ,
      N NUMBER(38,0),
      P NUMBER(10,2),
      PAYLOAD VARIANT,
      primary key (DEVICE_GUID, SEEN)
    );`);
    expect(r.problems).toEqual([]);
    const t = r.tables[0];
    expect(t.name).toBe('Device Telemetry');
    expect(t.columns.map((c) => c.type)).toEqual(['text', 'text', 'timestamp', 'int', 'decimal', 'other']);
    expect(t.compositeKeys).toEqual([['DEVICE_GUID', 'SEEN']]);
    expect(t.columns[0].pk).toBe(false);
  });

  it('reads BigQuery types and backticks', () => {
    const r = parseDdl("CREATE TABLE `proj.ds.users` (user_id INT64 NOT NULL, email STRING, tags ARRAY<STRING>, meta STRUCT<a INT64, b STRING>, d DATETIME, ok BOOL)");
    expect(r.problems).toEqual([]);
    expect(r.tables[0].name).toBe('users');
    expect(r.tables[0].columns.map((c) => [c.name, c.type])).toEqual([
      ['user_id', 'int'], ['email', 'text'], ['tags', 'other'], ['meta', 'other'], ['d', 'timestamp'], ['ok', 'bool'],
    ]);
  });

  it('reads table-level foreign keys', () => {
    const r = parseDdl(`CREATE TABLE a (id int primary key); CREATE TABLE b (id int, a_id int, CONSTRAINT fk FOREIGN KEY (a_id) REFERENCES a (id));`);
    expect(r.tables[1].columns[1].references).toEqual({ table: 'a', column: 'id' });
  });

  it('reports what it could not read instead of dropping it', () => {
    const r = parseDdl(`CREATE TABLE ok (a int); CREATE TABLE broken (a int; SELECT 1; CREATE VIEW v AS SELECT 1;`);
    expect(r.tables.map((t) => t.name)).toEqual(['ok']);
    expect(r.problems.length).toBeGreaterThanOrEqual(1);
    expect(r.problems.some((p) => p.message.includes('broken'))).toBe(true);
  });
});

describe('keys declared after the table (pg_dump style)', () => {
  it('reads ALTER TABLE ADD CONSTRAINT and CREATE UNIQUE INDEX', () => {
    const r = parseDdl(`
      CREATE TABLE public.customer (customer_id integer NOT NULL, email text);
      CREATE TABLE public.rental (rental_id integer NOT NULL, customer_id integer NOT NULL, staff_id integer);
      ALTER TABLE ONLY public.customer ADD CONSTRAINT customer_pkey PRIMARY KEY (customer_id);
      ALTER TABLE ONLY public.rental
          ADD CONSTRAINT rental_pkey PRIMARY KEY (rental_id);
      ALTER TABLE ONLY public.rental
          ADD CONSTRAINT rental_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customer(customer_id) ON UPDATE CASCADE ON DELETE RESTRICT;
      CREATE UNIQUE INDEX idx_customer_email ON public.customer USING btree (email);
    `);
    const customer = r.tables.find((t) => t.name === 'customer')!;
    const rental = r.tables.find((t) => t.name === 'rental')!;
    expect(customer.columns.find((c) => c.name === 'customer_id')).toMatchObject({ pk: true, unique: true });
    expect(customer.columns.find((c) => c.name === 'email')?.unique).toBe(true);
    expect(rental.columns.find((c) => c.name === 'rental_id')?.pk).toBe(true);
    expect(rental.columns.find((c) => c.name === 'customer_id')?.references).toEqual({ table: 'customer', column: 'customer_id' });
    expect(r.problems).toEqual([]);
  });
});

describe('links from definitions alone (found on the EHRSQL schema)', () => {
  it("doesn't link two tables because each has its own ROW_ID, and doesn't report DROP TABLE as a problem", async () => {
    const { buildWorkspace } = await import('../src/core/workspace');
    const { linksFor } = await import('../src/core/analyse');
    const ws = await buildWorkspace(
      undefined,
      [],
      `DROP TABLE IF EXISTS A; CREATE TABLE A (ROW_ID INT PRIMARY KEY, X TEXT);
       DROP TABLE IF EXISTS B; CREATE TABLE B (ROW_ID INT PRIMARY KEY, Y TEXT);`,
    );
    expect(ws.problems).toEqual([]);
    expect(await linksFor(ws)).toEqual([]);
  });
  it('a column declared as pointing at one table is not also a key into another table with the same column name', async () => {
    const { buildWorkspace } = await import('../src/core/workspace');
    const { linksFor } = await import('../src/core/analyse');
    const ws = await buildWorkspace(
      undefined,
      [],
      `CREATE TABLE D_DIAG (ICD9_CODE TEXT UNIQUE, TITLE TEXT);
       CREATE TABLE D_PROC (ICD9_CODE TEXT UNIQUE, TITLE TEXT);
       CREATE TABLE DIAG (HADM_ID INT, ICD9_CODE TEXT, FOREIGN KEY (ICD9_CODE) REFERENCES D_DIAG(ICD9_CODE));`,
    );
    const pairs = (await linksFor(ws)).map((l) => new Set([l.a.table, l.b.table]));
    const has = (x: string, y: string) => pairs.some((p) => p.has(x) && p.has(y));
    expect(has('DIAG', 'D_DIAG')).toBe(true);
    expect(has('DIAG', 'D_PROC')).toBe(false);
  });
});

describe('pg_dump files (adversarial review, 2026-12-13)', () => {
  it('reads tables past function bodies, and folds partitions into their parent with their keys', () => {
    const r = parseDdl(`
      CREATE FUNCTION public.f() RETURNS int LANGUAGE plpgsql AS $_$ BEGIN IF 1 < 2 THEN RETURN 1; END IF; END $_$;
      CREATE DOMAIN public.year AS integer;
      SELECT pg_catalog.set_config('search_path', '', false);
      CREATE TABLE public.staff (staff_id integer NOT NULL);
      CREATE TABLE public.payment (payment_id integer, staff_id integer NOT NULL) PARTITION BY RANGE (payment_id);
      CREATE TABLE public.payment_p1 (payment_id integer, staff_id integer NOT NULL);
      ALTER TABLE ONLY public.payment ATTACH PARTITION public.payment_p1 FOR VALUES FROM (1) TO (100);
      ALTER TABLE ONLY public.staff ADD CONSTRAINT staff_pkey PRIMARY KEY (staff_id);
      ALTER TABLE ONLY public.payment_p1 ADD CONSTRAINT p1_staff_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(staff_id);
    `);
    expect(r.problems).toEqual([]);
    expect(r.tables.map((t) => t.name).sort()).toEqual(['payment', 'staff']);
    expect(r.tables.find((t) => t.name === 'payment')!.columns.find((c) => c.name === 'staff_id')!.references).toEqual({ table: 'staff', column: 'staff_id' });
  });
  it('still reads BigQuery ARRAY<STRING> types', () => {
    const r = parseDdl('CREATE TABLE `p.d.t` (id INT64, tags ARRAY<STRING>, s STRUCT<a INT64, b STRING>); CREATE TABLE u (id INT64);');
    expect(r.tables.map((t) => t.name)).toEqual(['t', 'u']);
  });
});
