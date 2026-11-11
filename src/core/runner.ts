// The one interface between the core and a SQL engine. The web app passes DuckDB-Wasm,
// the CLI passes @duckdb/node-api, and every line of SQL in the core runs on both.

export type Row = Record<string, string | number | boolean | null>;

export interface QueryRunner {
  all(sql: string): Promise<Row[]>;
  run(sql: string): Promise<void>;
}

/** Quote an identifier for DuckDB. */
export function qi(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Quote a string literal for DuckDB. */
export function ql(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Turn a file name into a table name: "County Population (2023).csv" -> county_population_2023 */
export function tableNameFromFile(file: string): string {
  const base = file.replace(/^.*[\\/]/, '').replace(/\.(csv|tsv|txt|parquet|json|ndjson|jsonl)(\.gz)?$/i, '');
  const s = base.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[a-z_]/.test(s) ? s : `t_${s}`;
}

export type FileKind = 'csv' | 'parquet' | 'json';

export function fileKind(file: string): FileKind | null {
  const f = file.toLowerCase().replace(/\.gz$/, '');
  if (/\.(csv|tsv|txt)$/.test(f)) return 'csv';
  if (f.endsWith('.parquet')) return 'parquet';
  if (/\.(json|ndjson|jsonl)$/.test(f)) return 'json';
  return null;
}

/**
 * SQL that loads a registered file as a table. CSVs load as text so codes keep their
 * leading zeros (01001 stays 01001); types are inferred from values in the profiler.
 */
export function loadSql(table: string, path: string, kind: FileKind): string {
  const p = ql(path);
  switch (kind) {
    case 'csv':
      return `CREATE OR REPLACE TABLE ${qi(table)} AS SELECT * FROM read_csv(${p}, all_varchar = true, header = true, null_padding = true)`;
    case 'parquet':
      return `CREATE OR REPLACE TABLE ${qi(table)} AS SELECT * FROM read_parquet(${p})`;
    case 'json':
      return `CREATE OR REPLACE TABLE ${qi(table)} AS SELECT * FROM read_json_auto(${p})`;
  }
}
