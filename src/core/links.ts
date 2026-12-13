// Link detection: candidate joins between tables, the evidence for each, and a class.
// Data mode computes match rates in SQL; DDL mode only has declared keys and names.
import type { ColumnProfile, TableProfile } from './profile.js';
import { qi, type QueryRunner } from './runner.js';
import type { Column, Schema, Table } from './schema.js';

export const THRESHOLDS = {
  strong: 0.95,
  weak: 0.5,
  unique: 0.98,
  collision: 0.05,
  entity_min: 0.2,
  overlap_probe: 0.2,
} as const;
export type Thresholds = typeof THRESHOLDS;

export type LinkClass = 'key' | 'declared' | 'weak' | 'broken' | 'many_to_many' | 'entity_match' | 'name_collision' | 'none';

/** One side of a link: a column, or two columns glued together (a derived key). */
export interface Side {
  table: string;
  columns: string[];
}

export interface DataEvidence {
  rows_a: number;
  rows_b: number;
  distinct_a: number;
  distinct_b: number;
  uniq_a: number;
  uniq_b: number;
  containment_a_in_b: number;
  containment_b_in_a: number;
  matched_rows_a: number;
  matched_rows_b: number;
  matched_rows_a_n: number;
  matched_rows_b_n: number;
  /** rows with no key at all (null or empty); excluded from the match share */
  null_rows_a: number;
  null_rows_b: number;
  /** after the normalisation named in needs_normalisation, if any */
  normalised_matched_rows_a?: number;
  normalised_matched_rows_b?: number;
  needs_normalisation?: 'lower_trim' | 'strip_leading_zeros';
  unmatched_examples_a: string[];
  unmatched_examples_b: string[];
}

export interface DirectedClass {
  cls: LinkClass;
  why: string;
  /** travelling this way, the target side is not unique, so rows multiply */
  fanout: boolean;
  /** an identifying attribute (email, phone) that behaves like a key this way */
  natural_key: boolean;
  /** share of driving rows that find a match (data mode) */
  matched?: number;
}

export interface DdlEvidence {
  declared_fk: boolean;
  a_is_key: boolean;
  b_is_key: boolean;
  name_match: boolean;
  type_match: boolean;
}

export interface Link {
  id: string;
  a: Side;
  b: Side;
  /** the stronger of the two directions; used to draw the graph */
  class: LinkClass;
  class_from_a: DirectedClass;
  class_from_b: DirectedClass;
  /** which side is the "one" side of the join, if either */
  one_side: 'a' | 'b' | 'both' | 'none';
  attribute: boolean;
  name_match: boolean;
  data?: DataEvidence;
  ddl?: DdlEvidence;
  sql?: string;
  why: string;
  /** label column per table, used to name unmatched rows */
  label_a?: string;
  label_b?: string;
}

export function sideLabel(s: Side): string {
  return s.columns.length === 1 ? `${s.table}.${s.columns[0]}` : `${s.table}.(${s.columns.join(' || ')})`;
}

// ---------- names ----------

const ABBREV: Record<string, string> = {
  org: 'organization', orgs: 'organization', organisation: 'organization', acct: 'account', cust: 'customer',
  dev: 'device', usr: 'user', prod: 'product', emp: 'employee', dept: 'department', loc: 'location',
  addr: 'address', cty: 'county', st: 'state', num: 'number', no: 'number', nbr: 'number',
};

// -ies words whose singular ends in -ie (or doesn't change), not -y.
const IE_PLURALS = new Set(['movies', 'cookies', 'zombies', 'calories', 'rookies', 'selfies', 'goalies', 'smoothies', 'genies', 'hoodies', 'sorties', 'prairies', 'pies', 'ties', 'lies']);
const SAME_PLURALS = new Set(['series', 'species', 'news', 'status', 'bus', 'gas', 'analysis', 'basis']);

function singular(w: string): string {
  if (SAME_PLURALS.has(w)) return w;
  if (IE_PLURALS.has(w)) return w.slice(0, -1);
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ses') || w.endsWith('xes')) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) return w.slice(0, -1);
  return w;
}

export function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    // an acronym before a word: PULocationID -> PU_Location_ID, HTTPServer -> HTTP_Server
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([A-Za-z])(\d)/g, '$1_$2')
    .replace(/(\d)([A-Za-z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => ABBREV[w] ?? w)
    .map(singular);
}

function normName(name: string): string {
  return nameTokens(name).join('_');
}

// Names every table can have for its own rows. Two tables sharing one isn't a link unless it's declared:
// MIMIC gives every table a ROW_ID primary key, and pairing them made 136 false links.
const GENERIC = new Set(['id', 'key', 'code', 'number', 'name', 'uuid', 'guid', 'row_id', 'rowid', 'row_num', 'row_number', 'pk', 'serial', 'record_id', 'sequence', 'seq']);

/** Do two column names refer to the same thing? Handles account_id vs accounts.id. */
export function namesMatch(ta: string, ca: string, tb: string, cb: string): boolean {
  const a = normName(ca);
  const b = normName(cb);
  if (a === b) return true;
  const tA = nameTokens(ta).filter((t) => !['crm', 'dim', 'fact', 'raw', 'stg', 'tbl'].includes(t));
  const tB = nameTokens(tb).filter((t) => !['crm', 'dim', 'fact', 'raw', 'stg', 'tbl'].includes(t));
  // b is "<tableA>_id" and a is "id" in tableA (or the reverse)
  const prefixed = (bare: string, other: string, tableTokens: string[]) =>
    GENERIC.has(bare) && tableTokens.length > 0 && other === [tableTokens[tableTokens.length - 1], bare].join('_');
  // A role in front of a key's name is still that key: PULocationID / DOLocationID -> LocationID,
  // parent_account_id -> account_id. Only for id-style names, not codes (billing_postal_code is an address).
  const ID_END = /(^|_)(id|key|guid|uuid)$/;
  const role = (long: string, short: string) => ID_END.test(short) && short.includes('_') && long.endsWith(`_${short}`);
  return prefixed(a, b, tA) || prefixed(b, a, tB) || role(a, b) || role(b, a);
}

/** Do two names share a word that means something (not id/key/no), or does one name the other's table? */
const WEAK_TOKENS = new Set(['id', 'key', 'code', 'no', 'num', 'number', 'nbr', 'nr', 'pk', 'fk', 'ref']);
function namesRelated(ta: string, ca: string, tb: string, cb: string): boolean {
  // at least one side has to look like an id: rental_duration and rental_id share a word, not a meaning
  if (![ca, cb].some((c) => nameTokens(c).some((t) => WEAK_TOKENS.has(t)))) return false;
  const a = nameTokens(ca).filter((t) => !WEAK_TOKENS.has(t));
  const b = nameTokens(cb).filter((t) => !WEAK_TOKENS.has(t));
  const idish = (c: string) => nameTokens(c).some((t) => WEAK_TOKENS.has(t));
  if (idish(ca) && idish(cb) && a.some((t) => b.includes(t))) return true;
  // customer.address_id -> address.address_id: one column names the other table, and the other is that table's own id
  const tA = nameTokens(ta);
  const tB = nameTokens(tb);
  const ownId = (toks: string[], table: string[]) => toks.every((t) => WEAK_TOKENS.has(t) || table.includes(t));
  return (idish(cb) && b.some((t) => tA.includes(t)) && ownId(nameTokens(ca), tA)) || (idish(ca) && a.some((t) => tB.includes(t)) && ownId(nameTokens(cb), tB));
}
/** Whole numbers with no leading zeros: counts, years, flags and auto-increment ids. Zero-padded codes (FIPS 01) aren't. */
const plainInt = (p: ColumnProfile) => (p.format === 'digits' || p.format === 'digits_fixed') && p.inferredType === 'int';

// ---------- attribute vs key ----------

const ATTRIBUTE_NAME = /(e?mail|phone|mobile|name|address|street|city|zip|postcode|postal|first|last|surname|dob|birth)/i;
const ATTRIBUTE_FORMAT = new Set(['email', 'phone', 'free_text', 'url']);

function isAttribute(col: string, profile?: ColumnProfile): boolean {
  if (profile && ATTRIBUTE_FORMAT.has(profile.format)) return true;
  if (profile && (profile.format === 'uuid' || profile.format === 'digits' || profile.format === 'digits_fixed')) return false;
  const tokens = nameTokens(col);
  // a postal code or ZIP is part of an address, even though it's called a code
  if (/(zip|postal|postcode)/i.test(col)) return true;
  if (tokens.some((t) => t === 'id' || t === 'key' || t === 'guid' || t === 'uuid' || t === 'code')) return false;
  return ATTRIBUTE_NAME.test(col);
}

// ---------- candidates ----------

const KEY_TOKENS = new Set(['id', 'key', 'code', 'guid', 'uuid', 'number', 'fips', 'geoid', 'sku', 'isbn', 'ein', 'npi', 'iso', 'ref']);

/** Could this column identify a record? Measures and categories can't. */
function keyLike(col: Column, profile?: ColumnProfile): boolean {
  // Declared keys count; uniqueness seen in data doesn't (a unique measure is still a measure).
  if (col.pk || col.references || (col.unique && !profile)) return true;
  if (nameTokens(col.name).some((t) => KEY_TOKENS.has(t))) return true;
  if (profile && (profile.format === 'uuid' || profile.format === 'digits_fixed' || profile.format === 'email')) return true;
  return isAttribute(col.name, profile);
}

function attrKind(name: string): 'email' | 'phone' | undefined {
  if (/e?mail/i.test(name)) return 'email';
  if (/phone|mobile/i.test(name)) return 'phone';
  return undefined;
}

/** A low-cardinality category (country, plan, status): shared values aren't a link between records. */
function categorical(p?: ColumnProfile): boolean {
  return !!p && p.distinct <= 200 && p.uniq < 0.05;
}

interface Candidate {
  a: Side;
  b: Side;
  declared: boolean;
  nameMatch: boolean;
  genericName?: boolean;
  reason: string;
}

function typesCompatible(x: Column, y: Column, px?: ColumnProfile, py?: ColumnProfile): boolean {
  if (px && py) {
    if (px.format === 'empty' || py.format === 'empty') return false;
    const kx = px.format;
    const ky = py.format;
    const numeric = (k: string) => k === 'digits' || k === 'digits_fixed';
    if (numeric(kx) && numeric(ky)) return true;
    if (kx === 'decimal' || ky === 'decimal' || kx === 'date' || ky === 'date' || kx === 'bool' || ky === 'bool') return false;
    return kx === ky || (numeric(kx) !== numeric(ky) ? false : true);
  }
  const keyish = (t: string) => t === 'int' || t === 'text' || t === 'other';
  if (x.type === y.type) return x.type !== 'decimal' && x.type !== 'date' && x.type !== 'timestamp' && x.type !== 'bool';
  return keyish(x.type) && keyish(y.type) && (x.type === 'int' || y.type === 'int') && x.type !== 'other' && y.type !== 'other';
}

function profileOf(profiles: Map<string, TableProfile>, table: string, column: string): ColumnProfile | undefined {
  return profiles.get(table)?.columns.find((c) => c.column === column);
}

/** Two adjacent fixed-width digit columns whose concatenation could be another table's key. */
function derivedSides(t: Table, profiles: Map<string, TableProfile>): { side: Side; width: number }[] {
  const out: { side: Side; width: number }[] = [];
  const p = profiles.get(t.name);
  if (!p) return out;
  for (let i = 0; i + 1 < p.columns.length; i++) {
    const x = p.columns[i];
    const y = p.columns[i + 1];
    if (x.format === 'digits_fixed' && y.format === 'digits_fixed' && x.minLen === x.maxLen && y.minLen === y.maxLen) {
      out.push({ side: { table: t.name, columns: [x.column, y.column] }, width: x.maxLen + y.maxLen });
    }
  }
  return out;
}

export async function findCandidates(schema: Schema, profiles: Map<string, TableProfile>, db?: QueryRunner): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (c: Candidate) => {
    const k = [sideLabel(c.a), sideLabel(c.b)].sort().join('|');
    if (seen.has(k)) return;
    seen.add(k);
    out.push(c);
  };
  const probes: { a: Side; b: Side }[] = [];
  const tables = [...schema.tables].sort((x, y) => x.name.localeCompare(y.name));
  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const A = tables[i];
      const B = tables[j];
      for (const ca of A.columns) {
        for (const cb of B.columns) {
          const pa = profileOf(profiles, A.name, ca.name);
          const pb = profileOf(profiles, B.name, cb.name);
          if (!typesCompatible(ca, cb, pa, pb)) continue;
          const declared =
            (ca.references?.table.toLowerCase() === B.name.toLowerCase() && ca.references.column.toLowerCase() === cb.name.toLowerCase()) ||
            (cb.references?.table.toLowerCase() === A.name.toLowerCase() && cb.references.column.toLowerCase() === ca.name.toLowerCase());
          // Two category columns (state, party, plan) sharing values isn't a link between records.
          // One category column against a unique one can be (a fact's state code to a states table).
          if (!declared && categorical(pa) && categorical(pb)) continue;
          // With definitions only, two email (or phone) columns are an attribute match even if named differently.
          const sameAttr = !pa && !pb && !!attrKind(ca.name) && attrKind(ca.name) === attrKind(cb.name);
          // A column declared as pointing at one table isn't also a key into another table that happens to
          // share its name: DIAGNOSES_ICD.ICD9_CODE references D_ICD_DIAGNOSES, not D_ICD_PROCEDURES.
          const elsewhere = (c: Column, other: Table) => !!c.references && c.references.table.toLowerCase() !== other.name.toLowerCase();
          const nameMatch = sameAttr || (namesMatch(A.name, ca.name, B.name, cb.name) && keyLike(ca, pa) && keyLike(cb, pb) && !elsewhere(ca, B) && !elsewhere(cb, A));
          const sharedFormat = !!pa && !!pb && pa.format === pb.format && ['email', 'uuid', 'digits_fixed', 'iso2', 'iso3', 'phone'].includes(pa.format) &&
            (pa.format !== 'digits_fixed' || pa.maxLen === pb.maxLen) &&
            // small whole numbers of the same width (flags, store 1-2, years) share a format by accident
            !(plainInt(pa) && plainInt(pb) && !namesRelated(A.name, ca.name, B.name, cb.name));
          const sideA = { table: A.name, columns: [ca.name] };
          const sideB = { table: B.name, columns: [cb.name] };
          if (declared || nameMatch || sharedFormat) {
            const genericName = GENERIC.has(nameTokens(ca.name).join('_')) && ca.name.toLowerCase() === cb.name.toLowerCase();
            add({ a: sideA, b: sideB, declared, nameMatch, genericName, reason: declared ? 'declared' : nameMatch ? 'name' : 'format' });
          } else if (
            db && pa && pb && (pa.format === 'free_text') === (pb.format === 'free_text') && pa.distinct > 1 && pb.distinct > 1 &&
            // Shared values only mean something if one side could be a key, or both are names (an entity match).
            // Two non-unique number columns (0-999 each) overlap by coincidence and link nothing.
            (pa.uniq >= THRESHOLDS.unique || pb.uniq >= THRESHOLDS.unique || pa.format === 'free_text') &&
            // An auto-increment id (0..n) contains every small number; overlap with one proves nothing.
            !pa.rowNumber && !pb.rowNumber &&
            // Two plain integer columns (1, 2, 3...) overlap by coincidence all the time: film.length and
            // rental.rental_id both hold 100. Only compare them when their names say they're related.
            !(plainInt(pa) && plainInt(pb) && !namesRelated(A.name, ca.name, B.name, cb.name))
          ) {
            // Free text is probed only against free text: two name columns that share values are an entity-match candidate.
            // Probes are batched into one query below; wide tables made per-pair probes take a minute.
            probes.push({ a: sideA, b: sideB });
          }
        }
      }
      // derived composite keys, both directions
      for (const [X, Y] of [[A, B], [B, A]] as const) {
        for (const d of derivedSides(X, profiles)) {
          for (const cy of Y.columns) {
            const py = profileOf(profiles, Y.name, cy.name);
            if (py && py.format === 'digits_fixed' && py.maxLen === d.width) {
              add({ a: d.side, b: { table: Y.name, columns: [cy.name] }, declared: false, nameMatch: false, reason: 'derived' });
            }
          }
        }
      }
    }
  }
  if (db && probes.length) {
    for (const p of await overlapBatch(db, probes)) add({ a: p.a, b: p.b, declared: false, nameMatch: false, reason: 'overlap' });
  }
  // Keep the strongest candidates if there are too many: declared keys, then name matches, then the rest.
  const rank = (c: Candidate) => (c.declared ? 0 : c.nameMatch ? 1 : 2);
  return out.length <= 400 ? out : [...out].sort((x, y) => rank(x) - rank(y)).slice(0, 400);
}

/**
 * Value-overlap probe for many column pairs in one query: a seeded sample of up to 200 distinct
 * values from each A column, checked against every distinct value of each B column.
 * Returns the pairs whose overlap reaches the probe threshold, in input order.
 */
let probeSeq = 0;

async function overlapBatch(db: QueryRunner, pairs: { a: Side; b: Side }[]): Promise<{ a: Side; b: Side }[]> {
  const key = (s: Side) => `${s.table}\u0000${s.columns[0]}`;
  const ids = new Map<string, number>();
  const sides = new Map<number, Side>();
  for (const p of pairs) {
    for (const s of [p.a, p.b]) {
      if (!ids.has(key(s))) {
        ids.set(key(s), ids.size);
        sides.set(ids.size - 1, s);
      }
    }
  }
  const aIds = new Set(pairs.map((p) => ids.get(key(p.a))!));
  const bIds = new Set(pairs.map((p) => ids.get(key(p.b))!));
  // Names unique to this call: two analyses running at once (a double tap) must not share them.
  const tag = `${Date.now().toString(36)}_${(probeSeq++).toString(36)}`;
  const vals = `__ac_vals_${tag}`;
  const samp = `__ac_samp_${tag}`;
  await db.run(`CREATE OR REPLACE TEMP TABLE ${vals} (col_id INTEGER, v VARCHAR)`);
  await db.run(`CREATE OR REPLACE TEMP TABLE ${samp} (col_id INTEGER, v VARCHAR)`);
  try {
    for (const [id, s] of sides) {
      const v = `trim(CAST(${qi(s.columns[0])} AS VARCHAR))`;
      if (bIds.has(id)) await db.run(`INSERT INTO ${vals} SELECT DISTINCT ${id}, ${v} FROM ${qi(s.table)} WHERE ${v} <> ''`);
      if (aIds.has(id)) {
        await db.run(
          `INSERT INTO ${samp} SELECT ${id}, v FROM (SELECT DISTINCT ${v} AS v FROM ${qi(s.table)} WHERE ${v} <> '') USING SAMPLE reservoir(200 ROWS) REPEATABLE (42)`,
        );
      }
    }
    const rows = await db.all(`WITH n AS (SELECT col_id, count(*) AS n FROM ${samp} GROUP BY 1)
      SELECT s.col_id AS a, v.col_id AS b, count(*) * 1.0 / max(n.n) AS o
      FROM ${samp} s JOIN ${vals} v ON s.v = v.v JOIN n ON n.col_id = s.col_id
      GROUP BY 1, 2`);
    const hit = new Set(rows.filter((r) => Number(r.o) >= THRESHOLDS.overlap_probe).map((r) => `${r.a}:${r.b}`));
    return pairs.filter((p) => hit.has(`${ids.get(key(p.a))}:${ids.get(key(p.b))}`));
  } finally {
    await db.run(`DROP TABLE IF EXISTS ${vals}`);
    await db.run(`DROP TABLE IF EXISTS ${samp}`);
  }
}

// ---------- evidence ----------

function expr(s: Side, norm?: 'lower_trim' | 'strip_leading_zeros'): string {
  const base = s.columns.map((c) => `coalesce(trim(CAST(${qi(c)} AS VARCHAR)), '')`).join(' || ');
  const nullable = s.columns.length === 1 ? `NULLIF(trim(CAST(${qi(s.columns[0])} AS VARCHAR)), '')` : `NULLIF(${base}, '')`;
  if (norm === 'lower_trim') return `lower(${nullable})`;
  if (norm === 'strip_leading_zeros') return `NULLIF(ltrim(${nullable}, '0'), '')`;
  return nullable;
}

/** SQL for the evidence of one link; also shown to the user so they can rerun it. */
export function evidenceSql(a: Side, b: Side, norm?: 'lower_trim' | 'strip_leading_zeros', filter?: string): string {
  const ea = expr(a, norm);
  const eb = expr(b, norm);
  const where = filter ? ` WHERE ${filter}` : '';
  return `WITH a AS (SELECT ${ea} AS v FROM ${qi(a.table)}${where}),
     b AS (SELECT ${eb} AS v FROM ${qi(b.table)}),
     da AS (SELECT DISTINCT v FROM a WHERE v IS NOT NULL),
     db AS (SELECT DISTINCT v FROM b WHERE v IS NOT NULL)
SELECT
  (SELECT count(*) FROM a) AS rows_a,
  (SELECT count(*) FROM b) AS rows_b,
  (SELECT count(v) FROM a) AS nonnull_a,
  (SELECT count(v) FROM b) AS nonnull_b,
  (SELECT count(*) FROM da) AS distinct_a,
  (SELECT count(*) FROM db) AS distinct_b,
  (SELECT count(*) FROM da WHERE v IN (SELECT v FROM db)) AS distinct_a_in_b,
  (SELECT count(*) FROM db WHERE v IN (SELECT v FROM da)) AS distinct_b_in_a,
  (SELECT count(*) FROM a WHERE v IN (SELECT v FROM db)) AS rows_a_matched,
  (SELECT count(*) FROM b WHERE v IN (SELECT v FROM da)) AS rows_b_matched`;
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;

async function measure(db: QueryRunner, a: Side, b: Side, norm?: 'lower_trim' | 'strip_leading_zeros', filter?: string) {
  const [r] = await db.all(evidenceSql(a, b, norm, filter));
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    rows_a: n('rows_a'),
    rows_b: n('rows_b'),
    distinct_a: n('distinct_a'),
    distinct_b: n('distinct_b'),
    uniq_a: n('nonnull_a') ? r4(n('distinct_a') / n('nonnull_a')) : 0,
    uniq_b: n('nonnull_b') ? r4(n('distinct_b') / n('nonnull_b')) : 0,
    containment_a_in_b: n('distinct_a') ? r4(n('distinct_a_in_b') / n('distinct_a')) : 0,
    containment_b_in_a: n('distinct_b') ? r4(n('distinct_b_in_a') / n('distinct_b')) : 0,
    // Share of rows that HAVE a key and find a match. An empty key means "not linked", not "broken".
    matched_rows_a: n('nonnull_a') ? r4(n('rows_a_matched') / n('nonnull_a')) : 0,
    matched_rows_b: n('nonnull_b') ? r4(n('rows_b_matched') / n('nonnull_b')) : 0,
    matched_rows_a_n: n('rows_a_matched'),
    matched_rows_b_n: n('rows_b_matched'),
    null_rows_a: n('rows_a') - n('nonnull_a'),
    null_rows_b: n('rows_b') - n('nonnull_b'),
  };
}

async function unmatched(db: QueryRunner, from: Side, to: Side, label: string | undefined, filter?: string): Promise<string[]> {
  const ef = expr(from);
  const et = expr(to);
  const where = filter ? ` AND ${filter}` : '';
  const lab = label && !from.columns.includes(label) ? `, min(trim(CAST(${qi(label)} AS VARCHAR))) AS l` : ', NULL AS l';
  const rows = await db.all(`SELECT ${ef} AS v${lab} FROM ${qi(from.table)} WHERE ${ef} IS NOT NULL${where}
    AND ${ef} NOT IN (SELECT ${et} FROM ${qi(to.table)} WHERE ${et} IS NOT NULL) GROUP BY 1 ORDER BY 1 LIMIT 10`);
  return rows.map((r) => (r.l ? `${r.v} · ${r.l}` : String(r.v)));
}

export interface DropCluster {
  column: string;
  value: string;
  /** rows with this value that fall out, and rows with this value in all */
  dropped: number;
  total: number;
  /** all rows that fall out, any value */
  allDropped: number;
  /** for a sum: how much of it the dropped rows carry, and the whole */
  lost?: number;
  whole?: number;
}

/**
 * Where the rows that find no match bunch up: the value of a small category column (a state, a segment)
 * that most of them share. "Every row that falls out is Connecticut" is the finding people miss.
 */
export async function whereTheyFall(db: QueryRunner, from: Side, to: Side, candidates: string[], measureCol?: string): Promise<DropCluster | undefined> {
  const ef = expr(from);
  const et = expr(to);
  const out = `${ef} IS NOT NULL AND ${ef} NOT IN (SELECT ${et} FROM ${qi(to.table)} WHERE ${et} IS NOT NULL)`;
  let best: (DropCluster & { score: number }) | undefined;
  for (const c of candidates) {
    const g = `trim(CAST(${qi(c)} AS VARCHAR))`;
    const [r] = await db.all(`WITH u AS (SELECT ${g} AS g FROM ${qi(from.table)} WHERE ${out}),
      top AS (SELECT g, count(*) AS dropped FROM u WHERE g IS NOT NULL AND g <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1)
      SELECT top.g, top.dropped, (SELECT count(*) FROM u) AS all_dropped,
        (SELECT count(*) FROM ${qi(from.table)} WHERE ${g} = top.g AND ${ef} IS NOT NULL) AS total FROM top`);
    if (!r) continue;
    const dropped = Number(r.dropped);
    const allDropped = Number(r.all_dropped);
    const total = Number(r.total);
    const share = dropped / allDropped;
    const coverage = dropped / total;
    if (allDropped < 2 || dropped < 2 || share < 0.6 || coverage < 0.5) continue;
    const score = share * coverage;
    if (!best || score > best.score) best = { column: c, value: String(r.g), dropped, total, allDropped, score };
  }
  if (!best) return undefined;
  if (measureCol) {
    const m = `TRY_CAST(${qi(measureCol)} AS DOUBLE)`;
    const [r] = await db.all(`SELECT sum(${m}) FILTER (WHERE ${out}) AS lost, sum(${m}) AS whole FROM ${qi(from.table)} WHERE ${ef} IS NOT NULL`);
    if (r && r.whole !== null) {
      best.lost = Number(r.lost ?? 0);
      best.whole = Number(r.whole);
    }
  }
  const { score: _s, ...cluster } = best;
  return cluster;
}

export async function measureLink(
  db: QueryRunner,
  a: Side,
  b: Side,
  labels: { a?: string; b?: string } = {},
  filter?: string,
): Promise<DataEvidence> {
  const raw = await measure(db, a, b, undefined, filter);
  const ev: DataEvidence = {
    ...raw,
    unmatched_examples_a: await unmatched(db, a, b, labels.a, filter),
    unmatched_examples_b: filter ? [] : await unmatched(db, b, a, labels.b),
  };
  // Try the obvious normalisations; record one if it lifts matches by 2 points or more.
  for (const norm of ['lower_trim', 'strip_leading_zeros'] as const) {
    const m = await measure(db, a, b, norm, filter);
    const lift = Math.max(m.matched_rows_a - raw.matched_rows_a, m.matched_rows_b - raw.matched_rows_b);
    if (lift >= 0.02) {
      ev.needs_normalisation = norm;
      ev.normalised_matched_rows_a = m.matched_rows_a;
      ev.normalised_matched_rows_b = m.matched_rows_b;
      break;
    }
  }
  return ev;
}

// ---------- classification ----------

/**
 * Class of a link travelling from one side to the other. Strength is directional: the
 * question is how many of the driving side's rows find their partner (spec §13.3).
 */
export function directedClass(
  from: 'a' | 'b',
  c: { declared: boolean; nameMatch: boolean; genericName?: boolean },
  attribute: boolean,
  data: DataEvidence | undefined,
  ddl: DdlEvidence | undefined,
  t: Thresholds = THRESHOLDS,
): DirectedClass {
  const base = { fanout: false, natural_key: false };
  if (data) {
    const fromA = from === 'a';
    const matched = fromA ? (data.normalised_matched_rows_a ?? data.matched_rows_a) : (data.normalised_matched_rows_b ?? data.matched_rows_b);
    const fromUnique = (fromA ? data.uniq_a : data.uniq_b) >= t.unique;
    const toUnique = (fromA ? data.uniq_b : data.uniq_a) >= t.unique;
    const maxContain = Math.max(data.containment_a_in_b, data.containment_b_in_a);
    if (c.nameMatch && maxContain < t.collision) {
      return { ...base, cls: 'name_collision', why: 'Same name, but the values barely overlap.', matched };
    }
    if (attribute) {
      if (toUnique && matched >= t.strong) {
        return { ...base, cls: 'key', natural_key: true, why: 'Joins on an attribute, but it behaves like a key here: unique on one side, and almost every row matches.', matched };
      }
      if (matched >= t.entity_min || maxContain >= t.entity_min) {
        return { ...base, cls: 'entity_match', why: 'The only thing in common is an attribute like an email, not an ID.', matched };
      }
      return { ...base, cls: 'none', why: 'Too little overlap.', matched };
    }
    if (!toUnique) {
      if (!fromUnique) {
        // Two non-unique ids (ratings.movieId, tags.movieId) are siblings under a shared parent:
        // rows multiply many-to-many. Matching records by attributes (entity_match) is above.
        if (maxContain >= t.entity_min) return { ...base, cls: 'many_to_many', fanout: true, why: 'Neither side is unique, so rows match many-to-many.', matched };
        return { ...base, cls: 'none', why: 'Too little overlap.', matched };
      }
      // one-to-many: travelling this way multiplies rows
      const cls: LinkClass = matched >= t.strong ? 'key' : matched >= t.weak ? 'weak' : matched >= t.entity_min ? 'broken' : 'none';
      return { ...base, cls, fanout: true, why: 'One row on this side matches many on the other.', matched };
    }
    if (matched >= t.strong) return { ...base, cls: 'key', why: 'The other side is unique, and almost every row finds its match.', matched };
    if (matched >= t.weak) return { ...base, cls: 'weak', why: 'The other side is unique, but a share of rows find no match.', matched };
    if (matched >= t.entity_min) return { ...base, cls: 'broken', why: 'A key on paper, but most rows find no match.', matched };
    return { ...base, cls: 'none', why: 'Too little overlap.', matched };
  }
  if (ddl) {
    const toKey = from === 'a' ? ddl.b_is_key : ddl.a_is_key;
    const fromKey = from === 'a' ? ddl.a_is_key : ddl.b_is_key;
    if (attribute && (ddl.name_match || c.declared)) {
      return { ...base, cls: 'entity_match', why: 'The only thing in common is an attribute like an email.' };
    }
    // Two bare "id" (or "name", "code") columns only mean something when declared as a key.
    const generic = !!c.genericName;
    if (ddl.declared_fk || (ddl.name_match && !generic && (toKey || fromKey))) {
      return { ...base, cls: 'declared', fanout: !toKey, why: ddl.declared_fk ? 'Declared as a foreign key.' : 'Names match and one side is a declared key.' };
    }
    if (ddl.name_match && !generic) {
      return { ...base, cls: 'many_to_many', why: 'Names match, but neither side is a declared key, so this is many-to-many.' };
    }
  }
  return { ...base, cls: 'none', why: '' };
}

export const CLASS_RANK: Record<LinkClass, number> = { key: 0, declared: 1, weak: 2, many_to_many: 3, broken: 4, entity_match: 5, name_collision: 6, none: 7 };

function labelColumn(profiles: Map<string, TableProfile>, table: string): string | undefined {
  const p = profiles.get(table);
  if (!p) return undefined;
  return (
    p.columns.find((c) => c.format === 'free_text' && /name|title|label/i.test(c.column))?.column ??
    p.columns.find((c) => /name|title|label/i.test(c.column) && c.format !== 'email')?.column
  );
}

export async function detectLinks(schema: Schema, profiles: Map<string, TableProfile>, db?: QueryRunner, t: Thresholds = THRESHOLDS): Promise<Link[]> {
  const cands = await findCandidates(schema, profiles, profiles.size ? db : undefined);
  const links: Link[] = [];
  for (const c of cands) {
    const ta = schema.tables.find((x) => x.name === c.a.table)!;
    const tb = schema.tables.find((x) => x.name === c.b.table)!;
    const pa = c.a.columns.length === 1 ? profileOf(profiles, c.a.table, c.a.columns[0]) : undefined;
    const pb = profileOf(profiles, c.b.table, c.b.columns[0]);
    const attribute = c.a.columns.length === 1 && (isAttribute(c.a.columns[0], pa) || isAttribute(c.b.columns[0], pb));
    let data: DataEvidence | undefined;
    let ddl: DdlEvidence | undefined;
    const hasData = !!db && profiles.has(c.a.table) && profiles.has(c.b.table);
    const labels = { a: labelColumn(profiles, c.a.table), b: labelColumn(profiles, c.b.table) };
    if (hasData) {
      data = await measureLink(db!, c.a, c.b, labels);
    } else {
      const col = (tbl: Table, n: string) => tbl.columns.find((x) => x.name === n);
      const ca = c.a.columns.length === 1 ? col(ta, c.a.columns[0]) : undefined;
      const cb = col(tb, c.b.columns[0]);
      ddl = {
        declared_fk: c.declared,
        a_is_key: !!ca && (ca.pk || ca.unique),
        b_is_key: !!cb && (cb.pk || cb.unique),
        name_match: c.nameMatch,
        type_match: !!ca && !!cb && ca.type === cb.type,
      };
    }
    const fromA = directedClass('a', c, attribute, data, ddl, t);
    const fromB = directedClass('b', c, attribute, data, ddl, t);
    const best = CLASS_RANK[fromA.cls] <= CLASS_RANK[fromB.cls] ? fromA : fromB;
    if (best.cls === 'none') continue;
    const one: Link['one_side'] = data
      ? data.uniq_a >= t.unique && data.uniq_b >= t.unique ? 'both' : data.uniq_a >= t.unique ? 'a' : data.uniq_b >= t.unique ? 'b' : 'none'
      : ddl!.a_is_key && ddl!.b_is_key ? 'both' : ddl!.a_is_key ? 'a' : ddl!.b_is_key ? 'b' : 'none';
    links.push({
      id: '',
      a: c.a,
      b: c.b,
      class: best.cls,
      class_from_a: fromA,
      class_from_b: fromB,
      one_side: one,
      attribute,
      name_match: c.nameMatch,
      data,
      ddl,
      sql: hasData ? evidenceSql(c.a, c.b, data?.needs_normalisation) : undefined,
      why: best.why,
      label_a: labels.a,
      label_b: labels.b,
    });
  }
  links.sort((x, y) => sideLabel(x.a).localeCompare(sideLabel(y.a)) || sideLabel(x.b).localeCompare(sideLabel(y.b)));
  links.forEach((l, i) => (l.id = `L${i + 1}`));
  return links;
}

