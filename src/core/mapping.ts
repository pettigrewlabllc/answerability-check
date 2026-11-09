// How a question is read: what it counts, what it touches, what it filters on, and at what level.
// The user confirms this before any verdict (spec §5.1).
import { nameTokens } from './links.js';
import type { TableProfile } from './profile.js';
import { qi, type QueryRunner } from './runner.js';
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

export interface Filter extends Concept {
  op?: '=';
  value?: string;
  /** equality filters with a value are applied before match rates are computed */
  applied?: boolean;
  note?: string;
}

export interface Mapping {
  status: 'draft' | 'confirmed';
  drafted_by: 'rules' | 'person';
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

// ---------- rule-based draft ----------

const SYNONYMS: Record<string, string[]> = {
  customer: ['customer', 'account', 'organization', 'user', 'client', 'contact'],
  revenue: ['revenue', 'amount', 'price', 'total', 'sale', 'invoice'],
  device: ['device', 'machine', 'endpoint', 'telemetry'],
  region: ['region', 'territory'],
  territory: ['territory', 'region'],
  active: ['active', 'last_seen', 'seen', 'status', 'is_active'],
  population: ['population', 'popestimate', 'pop'],
  area: ['area', 'aland', 'land', 'sqmi'],
  density: [],
  county: ['county', 'cty', 'ctyname'],
  state: ['state', 'stname'],
  ticket: ['ticket', 'case', 'support'],
  firmware: ['firmware', 'version'],
};

const STOP = new Set([
  'how', 'many', 'much', 'what', 'which', 'is', 'are', 'the', 'a', 'an', 'of', 'do', 'does', 'we', 'our', 'have', 'has', 'in', 'on', 'for',
  'and', 'or', 'to', 'by', 'per', 'each', 'every', 'across', 'with', 'from', 'at', 'there', 'number', 'count', 'total', 'average', 'avg', 'mean',
  'sum', 'last', 'this', 'that', 'were', 'was', 'be', 'it', 'its', 'their', 'all', 'running', 'raise', 'get', 'between', 'over', 'year', 'month',
  'day', 'week', 'days', 'most', 'top', 'than', 'more', 'less', 'versus', 'vs', 'compared', 'they', 'them', 'who', 'where', 'when',
]);

const words = (q: string) =>
  q
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

function sing(w: string): string {
  return nameTokens(w)[0] ?? w;
}

function matchScore(term: string, name: string): number {
  const toks = nameTokens(name);
  const variants = new Set([term, ...(SYNONYMS[term] ?? [])].map(sing));
  if (toks.some((t) => variants.has(t))) return toks.length === 1 ? 3 : 2;
  const flat = name.toLowerCase();
  for (const v of variants) if (v.length >= 4 && flat.includes(v)) return 1;
  return 0;
}

function bestColumn(schema: Schema, term: string, prefer?: string): string | undefined {
  let best: { b: string; s: number } | undefined;
  for (const t of schema.tables) {
    for (const c of t.columns) {
      const s = matchScore(term, c.name) + (t.name === prefer ? 0.5 : 0);
      if (s > 0 && (!best || s > best.s)) best = { b: `${t.name}.${c.name}`, s };
    }
  }
  return best?.b;
}

function bestTable(schema: Schema, term: string): string | undefined {
  let best: { t: string; s: number } | undefined;
  for (const t of schema.tables) {
    const s = matchScore(term, t.name);
    if (s > 0 && (!best || s > best.s || (s === best.s && t.name < best.t))) best = { t: t.name, s };
  }
  return best?.t;
}

function idColumn(schema: Schema, table: string): string | undefined {
  const t = schema.tables.find((x) => x.name === table);
  if (!t) return undefined;
  const pk = t.columns.find((c) => c.pk) ?? t.columns.find((c) => c.unique && /id|guid|uuid|key/i.test(c.name)) ?? t.columns.find((c) => /(^|_)(id|guid|uuid)$/i.test(c.name));
  return pk?.name;
}

/**
 * Draft a mapping from the question's words. A best guess for the user to fix, never a verdict input
 * on its own. Values of small text columns are matched too, so "Connecticut" becomes a filter.
 */
export async function draftMapping(question: string, schema: Schema, profiles: Map<string, TableProfile>, db?: QueryRunner): Promise<Mapping> {
  const w = words(question);
  const used = new Set<number>();
  const m: Mapping = {
    status: 'draft',
    drafted_by: 'rules',
    measure: { concept: '', kind: 'count_distinct', status: 'absent' },
    entities: [],
    filters: [],
    grain: [],
  };

  // Values: question words and two-word phrases that equal a value in a small text column.
  if (db) {
    const phrases: { text: string; idx: number[] }[] = [];
    for (let i = 0; i < w.length; i++) {
      if (!STOP.has(w[i])) phrases.push({ text: w[i], idx: [i] });
      if (i + 1 < w.length) phrases.push({ text: `${w[i]} ${w[i + 1]}`, idx: [i, i + 1] });
    }
    for (const p of profiles.values()) {
      for (const c of p.columns) {
        if (c.distinct === 0 || c.distinct > 1000 || c.format === 'email' || c.format === 'uuid' || c.format === 'digits' || c.format === 'digits_fixed') continue;
        const list = phrases.filter((x) => !x.idx.some((i) => used.has(i)) && x.text.length >= 3);
        if (!list.length) continue;
        const inList = list.map((x) => `'${x.text.replace(/'/g, "''")}'`).join(',');
        const hits = await db.all(
          `SELECT DISTINCT lower(trim(CAST(${qi(c.column)} AS VARCHAR))) AS v, min(trim(CAST(${qi(c.column)} AS VARCHAR))) AS raw FROM ${qi(p.table)} WHERE lower(trim(CAST(${qi(c.column)} AS VARCHAR))) IN (${inList}) GROUP BY 1 ORDER BY 1`,
        );
        for (const h of hits) {
          const ph = list.find((x) => x.text === h.v);
          if (!ph || ph.idx.some((i) => used.has(i))) continue;
          ph.idx.forEach((i) => used.add(i));
          m.filters.push({ concept: String(h.raw), binding: `${p.table}.${c.column}`, status: 'bound', op: '=', value: String(h.raw), applied: true });
        }
      }
    }
  }

  // Grain: words after "by", "per", "each".
  for (let i = 0; i < w.length - 1; i++) {
    if (['by', 'per', 'each'].includes(w[i]) && !used.has(i + 1)) {
      const term = sing(w[i + 1]);
      if (STOP.has(term)) continue;
      used.add(i + 1);
      const col = bestColumn(schema, term);
      m.grain.push(col ? { concept: term, binding: col, status: 'bound' } : { concept: term, status: 'absent' });
    }
  }

  // Measure: "how many X" / "number of X" → count distinct X; "total/sum/average X" → aggregate a column.
  const q = question.toLowerCase();
  const agg = q.match(/\b(total|sum of|average|avg|mean)\s+(\w+)/);
  const cnt = q.match(/\b(how many|number of|count of|count)\s+(?:\w+\s+)?(\w+)/);
  if (agg) {
    const term = sing(agg[2]);
    const col = bestColumn(schema, term);
    m.measure = { concept: term, kind: agg[1].startsWith('av') || agg[1] === 'mean' ? 'avg' : 'sum', status: col ? 'bound' : 'absent', binding: col };
    w.forEach((x, i) => sing(x) === term && used.add(i));
  } else if (cnt) {
    // prefer the noun that names a table: "how many active devices" → devices
    const after = w.slice(w.indexOf(cnt[1].split(' ').pop()!) + 1, w.indexOf(cnt[1].split(' ').pop()!) + 4).map(sing).filter((x) => !STOP.has(x));
    const term = after.find((x) => bestTable(schema, x)) ?? after[0] ?? sing(cnt[2]);
    const table = bestTable(schema, term);
    const id = table ? idColumn(schema, table) : undefined;
    m.measure = table
      ? { concept: term, kind: id ? 'count_distinct' : 'count', status: 'bound', binding: id ? `${table}.${id}` : table }
      : { concept: term, kind: 'count_distinct', status: 'absent' };
    w.forEach((x, i) => sing(x) === term && used.add(i));
  }

  // Everything else that names a table or column becomes an entity; known concepts that match nothing are absent.
  const seen = new Set([m.measure.concept, ...m.grain.map((g) => g.concept)]);
  for (let i = 0; i < w.length; i++) {
    if (used.has(i)) continue;
    const term = sing(w[i]);
    if (STOP.has(term) || term.length < 3 || seen.has(term)) continue;
    seen.add(term);
    if (term === 'active') {
      const col = bestColumn(schema, 'active', bindingTable(m.measure.binding));
      m.filters.push(col ? { concept: 'active', binding: col, status: 'bound', note: 'what counts as active is yours to define' } : { concept: 'active', status: 'absent' });
      continue;
    }
    const table = bestTable(schema, term);
    const col = table ? undefined : bestColumn(schema, term);
    if (table && table !== bindingTable(m.measure.binding)) m.entities.push({ concept: term, binding: table, status: 'bound' });
    else if (col) m.entities.push({ concept: term, binding: col, status: 'bound' });
    else if (SYNONYMS[term] !== undefined) m.entities.push({ concept: term, status: 'absent' });
  }
  if (!m.measure.concept) m.measure = { concept: 'rows', kind: 'count', status: 'absent' };
  return m;
}
