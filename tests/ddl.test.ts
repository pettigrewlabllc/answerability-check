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
