// Excel workbooks (.xlsx, .xls, .ods) become one CSV per sheet, then load like any other CSV.
// Spreadsheets people export by hand often have a title or notes above the header and blank
// rows between blocks; the header is the first row that is about as wide as the data.
import * as XLSX from 'xlsx';
import { tableNameFromFile } from './runner.js';

export interface Sheet {
  sheet: string;
  table: string;
  csv: string;
  /** rows above the header that were dropped (titles, notes) */
  skipped: number;
  rows: number;
}

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    const iso = new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
  }
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const filled = (r: unknown[]) => r.filter((v) => v !== null && v !== undefined && String(v).trim() !== '').length;

export function isExcel(file: string): boolean {
  return /\.(xlsx|xlsm|xls|ods)$/i.test(file);
}

export function excelSheets(bytes: Uint8Array, file: string): Sheet[] {
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true, dense: true });
  const base = tableNameFromFile(file.replace(/\.(xlsx|xlsm|xls|ods)$/i, '.csv'));
  const nonEmpty = wb.SheetNames.filter((n) => {
    const ws = wb.Sheets[n];
    return ws && ws['!ref'];
  });
  const out: Sheet[] = [];
  for (const name of nonEmpty) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
    if (!rows.length) continue;
    const width = Math.max(...rows.slice(0, 50).map(filled));
    if (width === 0) continue;
    const header = rows.findIndex((r) => filled(r) >= Math.max(1, Math.ceil(width * 0.6)));
    const body = rows.slice(header).filter((r) => filled(r) > 0);
    const cols = Math.max(...body.map((r) => r.length));
    const lines = body.map((r) => Array.from({ length: cols }, (_, i) => cell(r[i])).join(','));
    const table = nonEmpty.length === 1 ? base : `${base}_${tableNameFromFile(name + '.csv').replace(/^t_/, '')}`;
    out.push({ sheet: name, table, csv: lines.join('\n') + '\n', skipped: header, rows: body.length - 1 });
  }
  return out;
}
