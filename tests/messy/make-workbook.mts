// Writes tests/messy/sales_report.xlsx: what a hand-made export looks like. Run: npx tsx tests/messy/make-workbook.mts
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
const wb = XLSX.utils.book_new();
const orders = XLSX.utils.aoa_to_sheet([
  ['Q1 2024 sales report'],
  ['Prepared by finance, not for distribution'],
  [],
  ['order_id', 'customer_id', 'order_date', 'amount'],
  [1, 'C001', 45296, 120.5],
  [2, 'C002', 45333, 80],
  [3, 'C001', 45381, 15.25],
]);
for (const r of [5, 6, 7]) orders[`C${r}`].z = 'yyyy-mm-dd';
const customers = XLSX.utils.aoa_to_sheet([
  ['customer_id', 'name', 'region'],
  ['C001', 'Acme, Inc.', 'West'],
  ['C002', 'Bolt "Co"', 'East'],
]);
XLSX.utils.book_append_sheet(wb, orders, 'Orders');
XLSX.utils.book_append_sheet(wb, customers, 'Customer List');
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Notes');
writeFileSync(join(import.meta.dirname, 'sales_report.xlsx'), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
