// Reading tables straight from a database instead of exported files (CLI only).
// The source is attached read-only through DuckDB's scanners, each table is copied into the local
// DuckDB in full (no sampling: a sample of a parent table makes every child key look broken),
// and the declared keys are read from the source's catalog and handed over as DDL, so the
// workspace has both match rates and declared keys.
import { qi, ql, type QueryRunner } from '../core/runner.js';

export type SourceKind = 'postgres' | 'mysql' | 'sqlite' | 'duckdb';

export interface ConnectOptions {
  /** schema to read (Postgres default public, DuckDB default main) */
  schema?: string;
  /** only these tables */
  tables?: string[];
  /** refuse a table bigger than this many rows rather than copying it (default 20 million) */
  maxRows?: number;
  /** also read views (off by default: they mostly repeat tables, and some can't be read) */
  views?: boolean;
}

export interface ConnectResult {
  tables: string[];
  /** declared keys as CREATE TABLE text, for buildWorkspace */
  ddl: string;
  notes: string[];
}

export function sourceKind(url: string): SourceKind | null {
  if (/^postgres(ql)?:\/\//i.test(url) || /^(host|dbname)=/i.test(url)) return 'postgres';
  if (/^mysql:\/\//i.test(url)) return 'mysql';
  if (/^sqlite:/i.test(url) || /\.(sqlite3?|db)$/i.test(url)) return 'sqlite';
  if (/^duckdb:/i.test(url) || /\.duckdb$/i.test(url)) return 'duckdb';
  return null;
}

/** The URL with any password hidden, for messages. */
export function redact(url: string): string {
  return url.replace(/(\/\/[^:/@]+:)[^@]*@/, '$1***@').replace(/(password=)\S+/i, '$1***');
}

const SRC = '__ac_src';

interface KeyRow {
  table_name: string;
  column_name: string;
  constraint_type: string;
  ref_table: string | null;
  ref_column: string | null;
  constraint_name: string;
}

async function keysFor(db: QueryRunner, kind: SourceKind, schema: string): Promise<KeyRow[]> {
  const pick = (rows: Record<string, unknown>[]) =>
    rows.map((r) => ({
      table_name: String(r.table_name),
      column_name: String(r.column_name),
      constraint_type: String(r.constraint_type).toUpperCase(),
      ref_table: r.ref_table == null ? null : String(r.ref_table),
      ref_column: r.ref_column == null ? null : String(r.ref_column),
      constraint_name: String(r.constraint_name),
    }));
  if (kind === 'postgres') {
    const q = `SELECT tc.table_name, kcu.column_name, tc.constraint_type, tc.constraint_name,
        CASE WHEN tc.constraint_type = 'FOREIGN KEY' THEN ccu.table_name END AS ref_table,
        CASE WHEN tc.constraint_type = 'FOREIGN KEY' THEN ccu.column_name END AS ref_column
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      LEFT JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.table_schema
      WHERE tc.table_schema = '${schema.replace(/'/g, "''")}' AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
      ORDER BY 1, 4, 2`;
    return pick(await db.all(`SELECT * FROM postgres_query(${ql(SRC)}, ${ql(q)})`));
  }
  if (kind === 'mysql') {
    const q = `SELECT kcu.TABLE_NAME AS table_name, kcu.COLUMN_NAME AS column_name, tc.CONSTRAINT_TYPE AS constraint_type, tc.CONSTRAINT_NAME AS constraint_name,
        kcu.REFERENCED_TABLE_NAME AS ref_table, kcu.REFERENCED_COLUMN_NAME AS ref_column
      FROM information_schema.TABLE_CONSTRAINTS tc
      JOIN information_schema.KEY_COLUMN_USAGE kcu ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA AND kcu.TABLE_NAME = tc.TABLE_NAME
      WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.CONSTRAINT_TYPE IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
      ORDER BY 1, 4, 2`;
    return pick(await db.all(`SELECT * FROM mysql_query(${ql(SRC)}, ${ql(q)})`));
  }
  // DuckDB files and SQLite: DuckDB's own catalog of the attached database.
  const rows = await db.all(
    `SELECT table_name, constraint_type, constraint_text, constraint_column_names, referenced_table, referenced_column_names, constraint_index
     FROM duckdb_constraints() WHERE database_name = ${ql(SRC)} AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE') ORDER BY table_name, constraint_index`,
  );
  const out: KeyRow[] = [];
  for (const r of rows) {
    const cols = String(r.constraint_column_names ?? '').replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter(Boolean);
    const refs = String(r.referenced_column_names ?? '').replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter(Boolean);
    cols.forEach((c, i) =>
      out.push({
        table_name: String(r.table_name),
        column_name: c,
        constraint_type: String(r.constraint_type),
        ref_table: r.referenced_table == null || r.referenced_table === '' ? null : String(r.referenced_table),
        ref_column: refs[i] ?? null,
        constraint_name: `${r.table_name}_${r.constraint_index}`,
      }),
    );
  }
  return out;
}

/** CREATE TABLE text carrying only names and keys: the data supplies the rest. */
function keysAsDdl(tables: { name: string; local: string; columns: string[] }[], keys: KeyRow[]): string {
  const local = new Map(tables.map((t) => [t.name.toLowerCase(), t.local]));
  const out: string[] = [];
  for (const t of tables) {
    const mine = keys.filter((k) => k.table_name.toLowerCase() === t.name.toLowerCase());
    const groups = new Map<string, KeyRow[]>();
    for (const k of mine) groups.set(k.constraint_name, [...(groups.get(k.constraint_name) ?? []), k]);
    const parts = t.columns.map((c) => `  ${qi(c)} TEXT`);
    for (const g of groups.values()) {
      const cols = g.map((k) => qi(k.column_name)).join(', ');
      if (g[0].constraint_type === 'PRIMARY KEY') parts.push(`  PRIMARY KEY (${cols})`);
      else if (g[0].constraint_type === 'UNIQUE') parts.push(`  UNIQUE (${cols})`);
      else if (g.length === 1 && g[0].ref_table && g[0].ref_column && local.has(g[0].ref_table.toLowerCase())) {
        parts.push(`  FOREIGN KEY (${cols}) REFERENCES ${qi(local.get(g[0].ref_table.toLowerCase())!)} (${qi(g[0].ref_column)})`);
      }
    }
    out.push(`CREATE TABLE ${qi(t.local)} (\n${parts.join(',\n')}\n);`);
  }
  return out.join('\n\n');
}

export async function connectSource(db: QueryRunner, url: string, opts: ConnectOptions = {}): Promise<ConnectResult> {
  const kind = sourceKind(url);
  if (!kind) throw new Error(`can't tell what database ${redact(url)} is. Use postgres://, mysql://, sqlite:<file> or duckdb:<file>`);
  const target = url.replace(/^(sqlite|duckdb):/i, '');
  if (kind !== 'duckdb') await db.run(`INSTALL ${kind}; LOAD ${kind};`);
  try {
    await db.run(`ATTACH ${ql(target)} AS ${SRC} (TYPE ${kind}, READ_ONLY)`);
  } catch (e) {
    // never echo the connection string back with its password
    throw new Error(`couldn't connect to ${redact(url)}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0].replaceAll(target, redact(target))}`);
  }
  const schema = opts.schema ?? (kind === 'postgres' ? 'public' : kind === 'mysql' ? '' : 'main');
  const maxRows = opts.maxRows ?? 20_000_000;
  const notes: string[] = [];
  const listed = await db.all(
    `SELECT schema_name, table_name FROM duckdb_tables() WHERE database_name = ${ql(SRC)}${schema ? ` AND schema_name = ${ql(schema)}` : ''}
     ${opts.views ? `UNION ALL SELECT schema_name, view_name FROM duckdb_views() WHERE database_name = ${ql(SRC)} AND NOT internal${schema ? ` AND schema_name = ${ql(schema)}` : ''}` : ''}
     ORDER BY 2`,
  );
  // Postgres lists each partition and materialized view as a table too. The parent table already
  // holds every partition's rows, so reading both would double them up.
  const skip = new Set<string>();
  if (kind === 'postgres') {
    try {
      const q = `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = '${schema.replace(/'/g, "''")}' AND (c.relispartition OR c.relkind = 'm'${opts.views ? '' : " OR c.relkind = 'v'"})`;
      for (const r of await db.all(`SELECT * FROM postgres_query(${ql(SRC)}, ${ql(q)})`)) skip.add(String(r.name));
    } catch {
      // older servers or no catalog access: read everything listed
    }
  }
  const want = opts.tables?.map((t) => t.toLowerCase());
  const picked = listed.filter((r) => !skip.has(String(r.table_name)) && (!want || want.includes(String(r.table_name).toLowerCase())));
  const left = listed.filter((r) => skip.has(String(r.table_name))).length;
  if (left) notes.push(`Left out ${left} partitions and views: they repeat rows from the tables they come from.${opts.views ? '' : ' Add --views to read views too.'}`);
  if (want) for (const w of want) if (!picked.some((r) => String(r.table_name).toLowerCase() === w)) notes.push(`${w}: no such table in ${schema || 'the database'}`);
  const tables: { name: string; local: string; columns: string[] }[] = [];
  for (const r of picked) {
    const name = String(r.table_name);
    const from = `${SRC}.${qi(String(r.schema_name))}.${qi(name)}`;
    const local = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 't';
    // One table that can't be read (no permission, an unpopulated view) is skipped, not fatal.
    try {
      const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${from}`);
      if (Number(n) > maxRows) {
        notes.push(`${name}: skipped, ${Number(n).toLocaleString('en-US')} rows is over the ${maxRows.toLocaleString('en-US')} limit. Name the tables you need with --tables, or raise --max-rows.`);
        continue;
      }
      await db.run(`CREATE OR REPLACE TABLE ${qi(local)} AS SELECT * FROM ${from}`);
    } catch (e) {
      notes.push(`${name}: skipped, it couldn't be read (${(e instanceof Error ? e.message : String(e)).replace(/^[A-Za-z ]+Error: /, '').split('\n')[0].slice(0, 160)}).`);
      continue;
    }
    const cols = await db.all(`SELECT column_name FROM information_schema.columns WHERE table_catalog = current_database() AND table_name = ${ql(local)} ORDER BY ordinal_position`);
    tables.push({ name, local, columns: cols.map((c) => String(c.column_name)) });
  }
  let keys: KeyRow[] = [];
  try {
    keys = await keysFor(db, kind, schema);
  } catch (e) {
    notes.push(`Couldn't read declared keys (${(e instanceof Error ? e.message : String(e)).split('\n')[0]}), so only the data was used.`);
  }
  if (!keys.length && tables.length) notes.push('No declared keys found, so links come from the data alone.');
  await db.run(`DETACH ${SRC}`);
  return { tables: tables.map((t) => t.local), ddl: keys.length ? keysAsDdl(tables, keys) : '', notes };
}
