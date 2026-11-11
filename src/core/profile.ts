// Column profiling in SQL: distinct counts, nulls, uniqueness, fixed widths and format classes.
import { qi, type QueryRunner } from './runner.js';
import type { Column, NormType, Table } from './schema.js';

export type FormatClass =
  | 'email'
  | 'uuid'
  | 'digits_fixed'
  | 'digits'
  | 'iso2'
  | 'iso3'
  | 'phone'
  | 'url'
  | 'date'
  | 'decimal'
  | 'bool'
  | 'free_text'
  | 'code'
  | 'empty';

export interface ColumnProfile {
  table: string;
  column: string;
  rows: number;
  nonNull: number;
  distinct: number;
  /** distinct / non-null rows; 1 means every non-null value is different. */
  uniq: number;
  minLen: number;
  maxLen: number;
  format: FormatClass;
  inferredType: NormType;
  /** unique integers running densely from 0 or 1 (an auto-increment id): anything small fits inside one */
  rowNumber: boolean;
}

export interface TableProfile {
  table: string;
  rows: number;
  columns: ColumnProfile[];
}

const PATTERNS: [FormatClass, string][] = [
  ['email', `^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$`],
  ['uuid', `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`],
  ['digits', `^-?[0-9]+$`],
  ['decimal', `^-?[0-9]*\\.[0-9]+$`],
  ['date', `^([0-9]{4}[-/][0-9]{1,2}[-/][0-9]{1,2}|[0-9]{1,2}/[0-9]{1,2}/[0-9]{4})([ T][0-9:.]+.*)?$`],
  ['url', `^https?://`],
  ['phone', `^\\+?[0-9 ()-]{7,}$`],
  ['bool', `^(true|false|TRUE|FALSE|True|False|t|f|yes|no)$`],
];

export async function profileTable(db: QueryRunner, table: string): Promise<TableProfile> {
  const cols = await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = '${table.replace(/'/g, "''")}' ORDER BY ordinal_position`);
  const names = cols.map((c) => String(c.column_name));
  const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${qi(table)}`);
  const rows = Number(n);
  const step = Math.max(1, Math.ceil(rows / 200_000));
  const out: ColumnProfile[] = [];
  for (const name of names) {
    const v = `trim(CAST(${qi(name)} AS VARCHAR))`;
    const nn = `NULLIF(${v}, '')`;
    const checks = PATTERNS.map(([k, re]) => `count_if(regexp_full_match(${nn}, '${re}')) AS "p_${k}"`).join(', ');
    // Counts, lengths and ranges on every row; pattern shares on an evenly spaced sample when the
    // table is big (every nth row by rowid, so the result is the same every run).
    const [full] = await db.all(`SELECT
        count(${nn}) AS non_null,
        count(DISTINCT ${nn}) AS distinct_n,
        coalesce(min(length(${nn})), 0) AS min_len,
        coalesce(max(length(${nn})), 0) AS max_len,
        min(TRY_CAST(${nn} AS HUGEINT)) AS min_int,
        max(TRY_CAST(${nn} AS HUGEINT)) AS max_int
      FROM ${qi(table)}`);
    const from = step > 1 ? `(SELECT * FROM ${qi(table)} WHERE rowid % ${step} = 0)` : qi(table);
    const [pat] = await db.all(`SELECT
        count(${nn}) AS s_non_null,
        count_if(${nn} LIKE '% %') AS spaced,
        count_if(regexp_full_match(${nn}, '^[A-Za-z]{2}$')) AS alpha2,
        count_if(regexp_full_match(${nn}, '^[A-Za-z]{3}$')) AS alpha3,
        count_if(regexp_full_match(${nn}, '^0[0-9]+$')) AS lead_zero,
        ${checks}
      FROM ${from}`);
    const r = { ...full, ...pat };
    const nonNull = Number(r.non_null);
    const distinct = Number(r.distinct_n);
    const sampled = Number(r.s_non_null);
    const share = (k: string) => (sampled ? Number(r[k]) / sampled : 0);
    const minLen = Number(r.min_len);
    const maxLen = Number(r.max_len);
    let format: FormatClass = 'code';
    if (nonNull === 0) format = 'empty';
    else if (share('p_email') >= 0.9) format = 'email';
    else if (share('p_uuid') >= 0.95) format = 'uuid';
    else if (share('p_digits') >= 0.98) format = minLen === maxLen ? 'digits_fixed' : 'digits';
    else if (share('p_decimal') + share('p_digits') >= 0.98) format = 'decimal';
    else if (share('p_date') >= 0.95) format = 'date';
    else if (share('p_bool') >= 0.98) format = 'bool';
    else if (share('p_url') >= 0.9) format = 'url';
    else if (share('p_phone') >= 0.95) format = 'phone';
    else if (share('alpha2') >= 0.98 && maxLen === 2) format = 'iso2';
    else if (share('alpha3') >= 0.98 && maxLen === 3) format = 'iso3';
    else if (share('spaced') >= 0.3) format = 'free_text';

    let inferredType: NormType = 'text';
    if (format === 'digits' && Number(r.lead_zero) === 0) inferredType = 'int';
    else if (format === 'digits_fixed' && Number(r.lead_zero) === 0 && maxLen < 6) inferredType = 'int';
    else if (format === 'decimal') inferredType = 'decimal';
    else if (format === 'date') inferredType = minLen > 10 ? 'timestamp' : 'date';
    else if (format === 'bool') inferredType = 'bool';

    out.push({
      table,
      column: name,
      rows,
      nonNull,
      distinct,
      uniq: nonNull ? distinct / nonNull : 0,
      minLen,
      maxLen,
      format,
      inferredType,
      rowNumber:
        (format === 'digits' || format === 'digits_fixed') && distinct === nonNull && nonNull > 1 &&
        [0, 1].includes(Number(r.min_int)) && Number(r.max_int) - Number(r.min_int) + 1 === distinct,
    });
  }
  return { table, rows, columns: out };
}

/** Build a schema Table from a data profile (merged with DDL later if both exist). */
export function tableFromProfile(p: TableProfile): Table {
  return {
    name: p.table,
    source: 'data',
    rowCount: p.rows,
    columns: p.columns.map(
      (c): Column => ({
        name: c.column,
        type: c.inferredType,
        rawType: c.format,
        pk: false,
        unique: c.nonNull > 0 && c.uniq >= 0.98 && c.nonNull === c.rows,
        notNull: c.nonNull === c.rows,
      }),
    ),
  };
}
