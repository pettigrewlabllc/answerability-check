import { statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadFile } from '../src/core/load';
import { tableNameFromFile } from '../src/core/runner';
import { nodeRunner } from '../src/engine/node';

const DIR = join(import.meta.dirname, 'messy');
let db: Awaited<ReturnType<typeof nodeRunner>>;
beforeAll(async () => {
  db = await nodeRunner();
});
afterAll(() => db.close());

const load = (f: string) => loadFile(db, tableNameFromFile(f), join(DIR, f), undefined, statSync(join(DIR, f)).size);

describe('loadFile on messy real-world files', () => {
  it('reads latin-1 and says so', async () => {
    const r = await load('latin1_people.csv');
    expect(r.ok).toBe(true);
    expect(r.rows).toBe(3);
    expect(r.warnings[0]).toContain('latin-1');
    const [row] = await db.all(`SELECT name FROM latin1_people WHERE person_id = '1'`);
    expect(row.name).toBe('José Muñoz');
  });
  it('pads ragged rows instead of misreading the header', async () => {
    const r = await load('ragged.csv');
    expect(r.ok).toBe(true);
    const cols = await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = 'ragged' ORDER BY ordinal_position`);
    expect(cols.map((c) => c.column_name).slice(0, 3)).toEqual(['person_id', 'a', 'b']);
    expect(r.rows).toBe(3);
    expect(r.warnings.join(' ')).toContain('unnamed column');
  });
  it('handles semicolons, a byte-order mark, quoted newlines and duplicate headers', async () => {
    for (const [f, rows] of [['semicolon_visits.csv', 3], ['bom_scores.csv', 3], ['notes_multiline.csv', 3], ['dup_headers.csv', 2]] as const) {
      const r = await load(f);
      expect(r.ok, f).toBe(true);
      expect(r.rows, f).toBe(rows);
    }
    const cols = await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = 'bom_scores' ORDER BY ordinal_position`);
    expect(cols[0].column_name).toBe('person_id');
  });
  it('skips an empty file with a reason, keeps a header-only file as a definition', async () => {
    const e = await load('empty.csv');
    expect(e.ok).toBe(false);
    expect(e.error).toBe('the file is empty');
    const h = await load('header_only.csv');
    expect(h.ok).toBe(true);
    expect(h.rows).toBe(0);
  });
  it('reads JSON, NDJSON and Parquet', async () => {
    for (const f of ['nested.json', 'lines.ndjson', 'weights.parquet']) {
      const r = await load(f);
      expect(r.ok, f).toBe(true);
      expect(r.rows, f).toBeGreaterThan(0);
    }
  });
  it('refuses a file type it cannot read', async () => {
    const r = await loadFile(db, 'x', join(DIR, 'notes.xlsx'));
    expect(r.ok).toBe(false);
  });
});

describe('Excel workbooks', () => {
  it('loads each sheet as a table, skips title rows, keeps dates and quotes', async () => {
    const { readFileSync, writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { loadWorkbook } = await import('../src/core/load');
    const dir = mkdtempSync(join(tmpdir(), 'ac-xlsx-'));
    const rs = await loadWorkbook(db, 'sales_report.xlsx', readFileSync(join(DIR, 'sales_report.xlsx')), async (name, data) => {
      const p = join(dir, name);
      writeFileSync(p, data);
      return p;
    });
    expect(rs.map((r) => [r.table, r.ok, r.rows])).toEqual([
      ['sales_report_orders', true, 3],
      ['sales_report_customer_list', true, 2],
    ]);
    expect(rs[0].file).toBe('sales_report.xlsx › Orders');
    expect(rs[0].warnings[0]).toContain('header is row 4');
    const rows = await db.all(`SELECT order_date, amount FROM sales_report_orders ORDER BY order_id`);
    expect(rows[0]).toEqual({ order_date: '2024-01-05', amount: '120.5' });
    const [c] = await db.all(`SELECT name FROM sales_report_customer_list WHERE customer_id = 'C002'`);
    expect(c.name).toBe('Bolt "Co"');
  });
  it('reports a file that is not a workbook instead of failing the run', async () => {
    const { loadWorkbook } = await import('../src/core/load');
    const rs = await loadWorkbook(db, 'broken.xlsx', new TextEncoder().encode('not a zip'), async (n) => n);
    expect(rs[0].ok).toBe(false);
  });
});
