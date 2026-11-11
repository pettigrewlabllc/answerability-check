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
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const pad = (n: number) => String(n).padStart(2, '0');
const filled = (r: unknown[]) => r.filter((v) => v !== null && v !== undefined && String(v).trim() !== '').length;

export function isExcel(file: string): boolean {
  return /\.(xlsx|xlsm|xls|ods)$/i.test(file);
}

export function excelSheets(bytes: Uint8Array, file: string): Sheet[] {
  // Dates stay serial numbers here and are written out from the serial, so no timezone gets in.
  const wb = XLSX.read(bytes, { type: 'array', cellDates: false, cellNF: true });
  for (const n of wb.SheetNames) {
    const ws = wb.Sheets[n];
    for (const addr of Object.keys(ws)) {
      if (addr[0] === '!') continue;
      const c = ws[addr] as XLSX.CellObject;
      if (c.t === 'n' && typeof c.v === 'number' && c.z && XLSX.SSF.is_date(String(c.z))) {
        const d = XLSX.SSF.parse_date_code(c.v);
        const day = `${d.y}-${pad(d.m)}-${pad(d.d)}`;
        ws[addr] = { t: 's', v: d.H || d.M || d.S ? `${day} ${pad(d.H)}:${pad(d.M)}:${pad(Math.floor(d.S))}` : day };
      } else if (c.t === 'd' && c.v instanceof Date) {
        ws[addr] = { t: 's', v: c.v.toISOString().slice(0, 10) };
      }
    }
  }
  const base = tableNameFromFile(file.replace(/\.(xlsx|xlsm|xls|ods)$/i, '.csv'));
  const nonEmpty = wb.SheetNames.filter((n) => {
    const ws = wb.Sheets[n];
    return ws && ws['!ref'];
  });
  const out: Sheet[] = [];
  for (const name of nonEmpty) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: true });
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
