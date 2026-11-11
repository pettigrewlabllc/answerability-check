// Loading one file into a table, the way real exports need it: ragged rows padded, a latin-1
// fallback, unreadable rows skipped only as a last resort and always counted. A bad file is
// reported and skipped; it never takes the other files down with it.
import { fileKind, qi, ql, tableNameFromFile, type FileKind, type QueryRunner } from './runner.js';

export interface LoadResult {
  file: string;
  table: string;
  ok: boolean;
  rows?: number;
  columns?: number;
  /** plain-language notes about what was done to read it */
  warnings: string[];
  /** why it couldn't be read at all */
  error?: string;
}

const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0].replace(/^[A-Za-z ]+Error: /, '');

async function count(db: QueryRunner, table: string): Promise<{ rows: number; columns: number }> {
  const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${qi(table)}`);
  const cols = await db.all(`SELECT count(*) AS c FROM information_schema.columns WHERE table_name = ${ql(table)}`);
  return { rows: Number(n), columns: Number(cols[0].c) };
}

async function paddedColumns(db: QueryRunner, table: string): Promise<number> {
  const cols = await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = ${ql(table)} ORDER BY ordinal_position`);
  return cols.filter((c) => /^column\d+$/.test(String(c.column_name))).length;
}

/**
 * Load a registered file (path as DuckDB sees it) into `table`.
 * CSV/TSV is read as text so codes keep their leading zeros.
 */
export async function loadFile(db: QueryRunner, table: string, path: string, kind: FileKind | null = fileKind(path), sizeBytes?: number): Promise<LoadResult> {
  const res: LoadResult = { file: path.replace(/^.*[\\/]/, ''), table, ok: false, warnings: [] };
  if (!kind) {
    res.error = 'not a file type this reads (CSV, TSV, Parquet, JSON or NDJSON)';
    return res;
  }
  if (sizeBytes === 0) {
    res.error = 'the file is empty';
    return res;
  }
  const p = ql(path);
  const t = qi(table);
  const csv = (extra: string) => `CREATE OR REPLACE TABLE ${t} AS SELECT * FROM read_csv(${p}, all_varchar = true, header = true, null_padding = true${extra})`;
  try {
    if (kind === 'parquet') await db.run(`CREATE OR REPLACE TABLE ${t} AS SELECT * FROM read_parquet(${p})`);
    else if (kind === 'json') await db.run(`CREATE OR REPLACE TABLE ${t} AS SELECT * FROM read_json_auto(${p})`);
    else {
      try {
        await db.run(csv(''));
      } catch (e1) {
        try {
          await db.run(csv(`, encoding = 'latin-1'`));
          res.warnings.push('Not valid UTF-8, so it was read as latin-1. Check accented letters look right.');
        } catch {
          // Last resort: keep every row that reads, and say how many didn't.
          let rejected: number | undefined;
          try {
            await db.run(csv(`, ignore_errors = true, store_rejects = true`));
            const [r] = await db.all(`SELECT count(DISTINCT line) AS n FROM reject_errors`);
            rejected = Number(r.n);
            await db.run(`DROP TABLE IF EXISTS reject_errors`).catch(() => undefined);
            await db.run(`DROP TABLE IF EXISTS reject_scans`).catch(() => undefined);
          } catch {
            throw e1;
          }
          res.warnings.push(
            rejected
              ? `${rejected.toLocaleString('en-US')} row${rejected === 1 ? '' : 's'} couldn't be read and ${rejected === 1 ? 'was' : 'were'} skipped (${firstLine(e1)}).`
              : `Some rows couldn't be read and were skipped (${firstLine(e1)}).`,
          );
        }
      }
      const padded = await paddedColumns(db, table);
      if (padded) res.warnings.push(`Some rows have more values than the header has names, so ${padded} unnamed column${padded === 1 ? ' was' : 's were'} added.`);
    }
    const { rows, columns } = await count(db, table);
    if (columns === 0 || (columns === 1 && rows === 0 && (await paddedColumns(db, table)) === 1)) {
      await db.run(`DROP TABLE IF EXISTS ${t}`);
      res.error = 'the file is empty';
      return res;
    }
    if (rows === 0) res.warnings.push('It has column names but no rows, so only its definition is used.');
    res.ok = true;
    res.rows = rows;
    res.columns = columns;
    return res;
  } catch (e) {
    await db.run(`DROP TABLE IF EXISTS ${t}`).catch(() => undefined);
    res.error = firstLine(e);
    return res;
  }
}

/**
 * Load every sheet of a workbook. `register` puts the sheet's CSV where DuckDB can read it and
 * returns that path (a temp file for the CLI, a registered buffer in the browser).
 */
export async function loadWorkbook(
  db: QueryRunner,
  file: string,
  bytes: Uint8Array,
  register: (name: string, data: Uint8Array) => Promise<string>,
  taken: Set<string> = new Set(),
): Promise<LoadResult[]> {
  const shown = file.replace(/^.*[\\/]/, '');
  let sheets;
  try {
    // loaded on first use: the spreadsheet reader is large and most people bring CSVs
    const { excelSheets } = await import('./excel.js');
    sheets = excelSheets(bytes, shown);
  } catch (e) {
    return [{ file: shown, table: tableNameFromFile(shown), ok: false, warnings: [], error: `couldn't open it as a spreadsheet (${firstLine(e)})` }];
  }
  if (!sheets.length) return [{ file: shown, table: tableNameFromFile(shown), ok: false, warnings: [], error: 'every sheet is empty' }];
  const out: LoadResult[] = [];
  for (const s of sheets) {
    let table = s.table;
    for (let k = 2; taken.has(table); k++) table = `${s.table}_${k}`;
    const data = new TextEncoder().encode(s.csv);
    const size = data.byteLength;
    const path = await register(`${table}.sheet.csv`, data);
    const r = await loadFile(db, table, path, 'csv', size);
    r.file = sheets.length > 1 ? `${shown} › ${s.sheet}` : shown;
    if (s.skipped) r.warnings.unshift(`The first ${s.skipped === 1 ? 'row looked like a title' : `${s.skipped} rows looked like a title or notes`}, so the header is row ${s.skipped + 1}.`);
    if (r.ok) taken.add(table);
    out.push(r);
  }
  return out;
}
