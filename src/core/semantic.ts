// dbt semantic models (MetricFlow's `semantic_models:` YAML) as declared relationships.
// A semantic model trusts the entity types it's given: primary and unique mean one row per key,
// foreign means many. This reads those declarations, turns them into keys the workspace already
// understands, and then checks each one against the data: is the declared "one" side really
// unique, and do the keys on the "many" side find it?
import { parse } from 'yaml';
import { qi, type QueryRunner } from './runner.js';

export type EntityType = 'primary' | 'unique' | 'foreign' | 'natural';

export interface SemanticEntity {
  name: string;
  type: EntityType;
  /** the column (expr), defaulting to the entity name */
  column: string;
}

export interface SemanticModel {
  name: string;
  table: string;
  entities: SemanticEntity[];
}

export interface DeclaredRelationship {
  entity: string;
  /** the side declared as one row per key (primary, unique or natural) */
  one: { model: string; table: string; column: string; type: EntityType };
  /** the side that points at it */
  many: { model: string; table: string; column: string; type: EntityType };
  /** what MetricFlow would make of a join this way round */
  declared: 'one-to-one' | 'many-to-one';
}

export interface RelationshipCheck extends DeclaredRelationship {
  status: 'holds' | 'duplicates' | 'leaks' | 'missing_column' | 'not_checked';
  /** rows on the one side, and how many of them repeat a key */
  oneRows?: number;
  duplicateKeys?: number;
  /** share of keyed rows on the many side that find the one side */
  matched?: number;
  manyRows?: number;
  detail: string;
}

export interface SemanticRead {
  models: SemanticModel[];
  relationships: DeclaredRelationship[];
  /** foreign-to-foreign and natural-to-natural pairs MetricFlow won't join */
  refused: { entity: string; a: string; b: string; why: string }[];
  problems: string[];
}

const TYPES = new Set<EntityType>(['primary', 'unique', 'foreign', 'natural']);
const ONE = new Set<EntityType>(['primary', 'unique', 'natural']);

/** `model: ref('orders')`, `ref("orders")`, `ref('pkg', 'orders')` or a node_relation alias -> orders */
function tableOf(m: Record<string, unknown>): string | undefined {
  const rel = m.node_relation as Record<string, unknown> | undefined;
  if (rel && typeof rel.alias === 'string') return rel.alias;
  if (typeof m.model === 'string') {
    const r = m.model.match(/ref\(\s*(?:['"][^'"]+['"]\s*,\s*)?['"]([^'"]+)['"]\s*\)/);
    return r ? r[1] : m.model.trim();
  }
  return undefined;
}

export function isSemanticYaml(text: string): boolean {
  return /^\s*semantic_models\s*:/m.test(text);
}

export function readSemanticModels(text: string): SemanticRead {
  const problems: string[] = [];
  let doc: Record<string, unknown>;
  try {
    doc = parse(text) as Record<string, unknown>;
  } catch (e) {
    return { models: [], relationships: [], refused: [], problems: [`couldn't read the YAML (${(e instanceof Error ? e.message : String(e)).split('\n')[0]})`] };
  }
  const models: SemanticModel[] = [];
  for (const raw of (doc?.semantic_models as Record<string, unknown>[] | undefined) ?? []) {
    const name = String(raw.name ?? '');
    const table = tableOf(raw);
    if (!name || !table) {
      problems.push(`a semantic model${name ? ` (${name})` : ''} has no model or table, so it was skipped`);
      continue;
    }
    const entities: SemanticEntity[] = [];
    for (const e of (raw.entities as Record<string, unknown>[] | undefined) ?? []) {
      const type = String(e.type ?? '').toLowerCase() as EntityType;
      if (!e.name || !TYPES.has(type)) {
        problems.push(`${name}: an entity with no name or an unknown type (${String(e.type)}) was skipped`);
        continue;
      }
      const expr = typeof e.expr === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.expr.trim()) ? e.expr.trim() : undefined;
      if (typeof e.expr === 'string' && !expr) problems.push(`${name}.${e.name}: its expr is a SQL expression, not a column, so it can't be checked`);
      else entities.push({ name: String(e.name), type, column: expr ?? String(e.name) });
    }
    models.push({ name, table, entities });
  }
  // Two models that share an entity name are declared to join on it (MetricFlow's rule).
  const relationships: DeclaredRelationship[] = [];
  const refused: SemanticRead['refused'] = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      for (const ea of models[i].entities) {
        const eb = models[j].entities.find((x) => x.name === ea.name);
        if (!eb) continue;
        const a = { model: models[i].name, table: models[i].table, column: ea.column, type: ea.type };
        const b = { model: models[j].name, table: models[j].table, column: eb.column, type: eb.type };
        const aOne = ONE.has(ea.type);
        const bOne = ONE.has(eb.type);
        if (ea.type === 'natural' && eb.type === 'natural') {
          refused.push({ entity: ea.name, a: a.model, b: b.model, why: 'natural to natural' });
        } else if (!aOne && !bOne) {
          refused.push({ entity: ea.name, a: a.model, b: b.model, why: 'foreign to foreign' });
        } else if (aOne && bOne) {
          relationships.push({ entity: ea.name, one: a, many: b, declared: 'one-to-one' });
        } else {
          relationships.push({ entity: ea.name, one: aOne ? a : b, many: aOne ? b : a, declared: 'many-to-one' });
        }
      }
    }
  }
  return { models, relationships, refused, problems };
}

/** The declarations as CREATE TABLE text, so the workspace gets them as declared keys. */
export function semanticAsDdl(read: SemanticRead): string {
  const cols = new Map<string, Map<string, string[]>>();
  const add = (table: string, column: string, bit: string) => {
    const t = cols.get(table) ?? new Map<string, string[]>();
    cols.set(table, t);
    t.set(column, [...(t.get(column) ?? []), bit].filter(Boolean));
  };
  for (const m of read.models) {
    for (const e of m.entities) add(m.table, e.column, e.type === 'primary' ? 'PRIMARY KEY' : e.type === 'unique' ? 'UNIQUE' : '');
  }
  for (const r of read.relationships) {
    if (r.declared === 'many-to-one') add(r.many.table, r.many.column, `REFERENCES ${qi(r.one.table)}(${qi(r.one.column)})`);
  }
  return [...cols]
    .map(([t, cs]) => `CREATE TABLE ${qi(t)} (\n${[...cs].map(([c, bits]) => `  ${qi(c)} TEXT${bits.length ? ' ' + [...new Set(bits)].join(' ') : ''}`).join(',\n')}\n);`)
    .join('\n\n');
}

const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;

/** Check each declared relationship against loaded tables. Tables not loaded are 'not_checked'. */
export async function checkRelationships(db: QueryRunner | undefined, read: SemanticRead, loaded: string[]): Promise<RelationshipCheck[]> {
  const have = new Map(loaded.map((t) => [t.toLowerCase(), t]));
  const out: RelationshipCheck[] = [];
  for (const r of read.relationships) {
    const oneT = have.get(r.one.table.toLowerCase());
    const manyT = have.get(r.many.table.toLowerCase());
    const label = `${r.many.table}.${r.many.column} → ${r.one.table}.${r.one.column}`;
    if (!db || !oneT || !manyT) {
      out.push({ ...r, status: 'not_checked', detail: `${label}: declared ${r.declared}, but there's no data for ${!oneT ? r.one.table : r.many.table} to check it against.` });
      continue;
    }
    const colsOf = async (t: string) =>
      new Map((await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = '${t.replace(/'/g, "''")}'`)).map((c) => [String(c.column_name).toLowerCase(), String(c.column_name)]));
    const oneCol = (await colsOf(oneT)).get(r.one.column.toLowerCase());
    const manyCol = (await colsOf(manyT)).get(r.many.column.toLowerCase());
    if (!oneCol || !manyCol) {
      out.push({ ...r, status: 'missing_column', detail: `${label}: ${!oneCol ? `${r.one.table} has no column ${r.one.column}` : `${r.many.table} has no column ${r.many.column}`}, so this declaration can't hold.` });
      continue;
    }
    const k = (_t: string, c: string) => `NULLIF(trim(CAST(${qi(c)} AS VARCHAR)), '')`;
    const [u] = await db.all(`SELECT count(${k(oneT, oneCol)}) AS n, count(DISTINCT ${k(oneT, oneCol)}) AS d FROM ${qi(oneT)}`);
    const oneRows = Number(u.n);
    const duplicateKeys = oneRows - Number(u.d);
    const [m] = await db.all(
      `SELECT count(*) AS n, count(o.k) AS hit FROM (SELECT ${k(manyT, manyCol)} AS k FROM ${qi(manyT)}) m
       LEFT JOIN (SELECT DISTINCT ${k(oneT, oneCol)} AS k FROM ${qi(oneT)}) o ON m.k = o.k WHERE m.k IS NOT NULL`,
    );
    const manyRows = Number(m.n);
    const matched = manyRows ? Number(m.hit) / manyRows : 0;
    const base = { ...r, oneRows, duplicateKeys, matched, manyRows };
    const oneLabel = r.one.type === 'primary' ? 'primary key' : r.one.type === 'unique' ? 'unique key' : 'natural key';
    // A natural key repeats by design (one row per validity window), so repeats aren't a finding there.
    if (duplicateKeys > 0 && r.one.type !== 'natural') {
      out.push({
        ...base,
        status: 'duplicates',
        detail: `Declared ${r.declared}, but the one side (${r.one.table}.${r.one.column}, a ${oneLabel}) has ${duplicateKeys.toLocaleString('en-US')} duplicate key${duplicateKeys === 1 ? '' : 's'} in ${oneRows.toLocaleString('en-US')} rows. Any join through it can count rows twice.`,
      });
    } else if (matched < 0.95) {
      out.push({
        ...base,
        status: 'leaks',
        detail: `${label}: declared ${r.declared}, and the one side is unique, but only ${pct(matched)} of ${manyRows.toLocaleString('en-US')} ${r.many.table} rows with a key find it.`,
      });
    } else {
      out.push({ ...base, status: 'holds', detail: `${label}. ${r.one.table}.${r.one.column} is unique, and ${pct(matched)} of ${r.many.table} rows find it.` });
    }
  }
  return out;
}
