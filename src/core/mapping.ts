// How a question is read: what it counts, what it touches, what it filters on, and at what level.
// The user confirms this before any verdict (spec §5.1).
import type { Schema } from './schema.js';

export type ConceptStatus = 'bound' | 'absent' | 'derivable';
export type MeasureKind = 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';

export interface Concept {
  concept: string;
  /** "table" or "table.column" */
  binding?: string;
  status: ConceptStatus;
  /** for derivable: what it could be worked out from */
  from?: string;
}

export interface Measure extends Concept {
  kind: MeasureKind;
}

/** '=' and '!=' compare text; the others compare as numbers, or as dates when the value is a date. */
export type FilterOp = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'last_days';
export const FILTER_OPS: FilterOp[] = ['=', '!=', '>', '>=', '<', '<=', 'last_days'];

export interface Filter extends Concept {
  op?: FilterOp;
  value?: string;
  /** equality filters with a value are applied before match rates are computed */
  applied?: boolean;
  note?: string;
}

export interface Mapping {
  status: 'draft' | 'confirmed';
  drafted_by: 'rules' | 'person' | 'model';
  /** words in the question the drafted reading doesn't account for (draft only; not saved) */
  unused_words?: string[];
  measure: Measure;
  entities: Concept[];
  filters: Filter[];
  grain: Concept[];
}

export interface Question {
  id: string;
  text: string;
  mapping?: Mapping;
}

export function bindingTable(binding?: string): string | undefined {
  if (!binding) return undefined;
  return binding.split('.')[0];
}

export function bindingColumn(binding?: string): string | undefined {
  if (!binding || !binding.includes('.')) return undefined;
  return binding.slice(binding.indexOf('.') + 1);
}

/** Every table a confirmed mapping needs on its path. */
export function requiredTables(m: Mapping): string[] {
  const all = [m.measure, ...m.entities, ...m.filters, ...m.grain].filter((c) => c.status === 'bound');
  return [...new Set(all.map((c) => bindingTable(c.binding)!).filter(Boolean))].sort();
}

/** Why a mapping can't be confirmed yet, or null if it can. */
export function mappingProblem(m: Mapping, schema: Schema): string | null {
  if (m.measure.status === 'bound' && !m.measure.binding) return 'Pick what this question counts.';
  for (const c of [m.measure, ...m.entities, ...m.filters, ...m.grain]) {
    if (c.status !== 'bound') continue;
    const t = schema.tables.find((x) => x.name === bindingTable(c.binding));
    if (!t) return `"${c.concept}" points at a table that isn't loaded.`;
    const col = bindingColumn(c.binding);
    if (col && !t.columns.some((x) => x.name === col)) return `"${c.concept}" points at a column that isn't in ${t.name}.`;
  }
  return null;
}

export { draftMapping } from './draft.js';
