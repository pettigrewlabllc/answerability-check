// Drafting a reading with a language model (opt-in). The model only proposes; every binding it
// returns is checked against the real tables, anything it invents becomes "not held", and the
// person still confirms the reading before any verdict. The verdict itself stays rule-based
// (ADR 0001, ADR 0005). No network here: the caller passes a `complete` function.
import { FILTER_OPS, type Concept, type Filter, type FilterOp, type Mapping, type MeasureKind } from './mapping.js';
import type { TableProfile } from './profile.js';
import { qi, type QueryRunner } from './runner.js';
import type { Schema } from './schema.js';

export type Complete = (prompt: string, jsonSchema: object) => Promise<string>;

const KINDS: MeasureKind[] = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'];

const CONCEPT = {
  type: 'object',
  properties: {
    concept: { type: 'string' },
    binding: { type: ['string', 'null'], description: 'table.column, or just table for a row count, or null if nothing here holds it' },
    status: { type: 'string', enum: ['bound', 'absent', 'derivable'] },
    from: { type: ['string', 'null'], description: 'for derivable: the columns it could be worked out from' },
  },
  required: ['concept', 'status'],
};

export const MAPPING_SCHEMA = {
  type: 'object',
  properties: {
    measure: { ...CONCEPT, properties: { ...CONCEPT.properties, kind: { type: 'string', enum: KINDS } }, required: ['concept', 'status', 'kind'] },
    filters: {
      type: 'array',
      items: { ...CONCEPT, properties: { ...CONCEPT.properties, op: { type: 'string', enum: FILTER_OPS }, value: { type: ['string', 'null'] } } },
    },
    grain: { type: 'array', items: CONCEPT },
  },
  required: ['measure', 'filters', 'grain'],
};

/** Table and column names, types, uniqueness and a few example values: what an analyst would glance at. */
export async function describeTables(schema: Schema, profiles: Map<string, TableProfile>, db?: QueryRunner): Promise<string> {
  const lines: string[] = [];
  for (const t of schema.tables) {
    const p = profiles.get(t.name);
    lines.push(`table ${t.name}${p ? ` (${p.rows} rows)` : ''}`);
    for (const c of t.columns) {
      const cp = p?.columns.find((x) => x.column === c.name);
      const bits: string[] = [cp ? cp.inferredType : c.type];
      if (c.pk) bits.push('primary key');
      if (c.references) bits.push(`references ${c.references.table}.${c.references.column}`);
      if (cp && cp.uniq >= 0.98) bits.push('unique');
      let sample = '';
      // Example values only for short text categories (status, region, payment type), never amounts, ids or contact details.
      if (db && cp && cp.distinct > 0 && cp.distinct <= 50 && ['code', 'free_text', 'iso2', 'iso3', 'bool'].includes(cp.format)) {
        const rows = await db.all(`SELECT DISTINCT CAST(${qi(c.name)} AS VARCHAR) AS v FROM ${qi(t.name)} WHERE ${qi(c.name)} IS NOT NULL ORDER BY 1 LIMIT 8`);
        sample = ` values: ${rows.map((r) => JSON.stringify(String(r.v))).join(', ')}${cp.distinct > 8 ? ', …' : ''}`;
      }
      lines.push(`  ${c.name}: ${bits.join(', ')}${sample}`);
    }
  }
  return lines.join('\n');
}

export function draftPrompt(question: string, tables: string): string {
  return [
    'You map a business question onto database tables. Do not answer the question.',
    'Return the reading: the measure (what is counted or summed, and how), the filters, and the breakdown (grain).',
    'Bind each part to a real table.column from the list, or to a table for a row count.',
    'If nothing here holds a part, mark it "absent". If it could be worked out from other columns (a month from a date), mark it "derivable" and say from what.',
    'Filter values must be written as they are stored (use the example values). Dates as YYYY-MM-DD; a year or month becomes a >= and a < filter.',
    'Never invent a table or column.',
    '',
    'Tables:',
    tables,
    '',
    `Question: ${question}`,
  ].join('\n');
}

/** Keep only what exists. An invented binding becomes absent, with a note, rather than an error. */
export function checkModelMapping(raw: string, schema: Schema): { mapping: Mapping; dropped: string[] } {
  const dropped: string[] = [];
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new Error('the model did not return a reading');
  }
  const exists = (b?: unknown): string | undefined => {
    if (typeof b !== 'string' || !b) return undefined;
    const [t, c] = b.split('.');
    const table = schema.tables.find((x) => x.name.toLowerCase() === t.toLowerCase());
    if (!table) return undefined;
    if (c === undefined) return table.name;
    const col = table.columns.find((x) => x.name.toLowerCase() === c.toLowerCase());
    return col ? `${table.name}.${col.name}` : undefined;
  };
  const concept = <T extends Concept>(x: unknown, extra: (o: Record<string, unknown>) => Partial<T> = () => ({})): T => {
    const o = (x ?? {}) as Record<string, unknown>;
    const name = String(o.concept ?? '').trim() || 'unnamed';
    const status = o.status === 'derivable' ? 'derivable' : o.status === 'bound' ? 'bound' : 'absent';
    const out = { concept: name, status, ...extra(o) } as T;
    if (status === 'bound') {
      const b = exists(o.binding);
      if (b) out.binding = b;
      else {
        out.status = 'absent';
        dropped.push(`${name} (${String(o.binding)})`);
      }
    }
    if (status === 'derivable' && typeof o.from === 'string' && o.from) out.from = o.from;
    return out;
  };
  const m = (j.measure ?? {}) as Record<string, unknown>;
  const kind = KINDS.includes(m.kind as MeasureKind) ? (m.kind as MeasureKind) : 'count';
  const filters = (Array.isArray(j.filters) ? j.filters : []).map((f) =>
    concept<Filter>(f, (o) => {
      const op = FILTER_OPS.includes(o.op as FilterOp) ? (o.op as FilterOp) : '=';
      const value = o.value === null || o.value === undefined || o.value === '' ? undefined : String(o.value);
      return value ? { op, value, applied: true } : {};
    }),
  );
  return {
    mapping: {
      status: 'draft',
      drafted_by: 'model',
      measure: { ...concept<Concept>(m), kind },
      entities: [],
      filters,
      grain: (Array.isArray(j.grain) ? j.grain : []).map((g) => concept<Concept>(g)),
    },
    dropped,
  };
}

export async function draftWithModel(question: string, schema: Schema, profiles: Map<string, TableProfile>, complete: Complete, db?: QueryRunner) {
  const raw = await complete(draftPrompt(question, await describeTables(schema, profiles, db)), MAPPING_SCHEMA);
  return checkModelMapping(raw, schema);
}
