// The rule-based draft of a reading: a best guess from the question's words, the table and column
// names, and the values of small text columns. Always shown for the user to fix and confirm.
import { nameTokens } from './links.js';
import type { Concept, Filter, FilterOp, Mapping, MeasureKind } from './mapping.js';
import type { ColumnProfile, TableProfile } from './profile.js';
import { qi, type QueryRunner } from './runner.js';
import type { Column, Schema, Table } from './schema.js';

/** Question word → name fragments it can match. Fragments are matched as whole tokens or, if 4+ letters, inside a name. */
const SYNONYMS: Record<string, string[]> = {
  customer: ['customer', 'account', 'organization', 'user', 'client', 'contact'],
  revenue: ['revenue', 'amount', 'price', 'total', 'sale', 'invoice'],
  raise: ['receipt', 'raised', 'contribution'],
  raised: ['receipt', 'raised', 'contribution'],
  money: ['receipt', 'amount', 'revenue'],
  device: ['device', 'machine', 'endpoint', 'telemetry'],
  region: ['region', 'territory'],
  territory: ['territory', 'region'],
  active: ['active', 'last_seen', 'seen', 'status', 'is_active'],
  population: ['population', 'popestimate', 'pop'],
  area: ['area', 'aland', 'land', 'sqmi'],
  county: ['county', 'cty', 'ctyname'],
  state: ['state', 'stname', 'st'],
  ticket: ['ticket', 'case', 'support'],
  firmware: ['firmware', 'version'],
  unit: ['unit', 'qty', 'quantity'],
  party: ['party', 'pty'],
  candidate: ['candidate', 'cand'],
  committee: ['committee', 'cmte'],
  type: ['type', 'tp', 'kind'],
  income: ['income', 'salary', 'earning'],
  cash: ['cash', 'coh'],
  value: ['value', 'total', 'amount'],
};

const STOP = new Set([
  'how', 'many', 'much', 'what', 'which', 'is', 'are', 'the', 'a', 'an', 'of', 'do', 'does', 'did', 'we', 'our', 'have', 'has', 'in', 'on', 'for',
  'and', 'or', 'to', 'by', 'per', 'each', 'every', 'across', 'with', 'from', 'at', 'there', 'number', 'count', 'total', 'average', 'avg', 'mean',
  'sum', 'last', 'this', 'that', 'were', 'was', 'be', 'it', 'its', 'their', 'all', 'running', 'get', 'between', 'over', 'year', 'month', 'day',
  'week', 'days', 'most', 'top', 'than', 'more', 'less', 'versus', 'vs', 'compared', 'they', 'them', 'who', 'where', 'when', 'cycle', 'us', 'there',
  'filed', 'sold', 'placed', 'open', 'opened', 'run', 'raise', 'raised', 'track', 'tracks', 'next', 'given', 'like', 'up', 'out', 'so', 'far',
  's', 'median', 'rate', 'pct', 'percent', 'share',
]);

/** State words ("active devices", "open tickets") narrow what's counted; they're filters, not the measure. */
const FILTER_WORDS = new Set(['active', 'inactive', 'current', 'open', 'closed', 'recent', 'paying', 'paid', 'churned', 'new']);

/** Words that ask for money: the measure is an amount column, summed, not a count of rows. */
const MONEY_WORDS = new Set(['sales', 'sale', 'revenue', 'revenues', 'payment', 'payments', 'make', 'made', 'earn', 'earned', 'earning', 'earnings', 'collect', 'collected', 'income', 'spend', 'spent', 'fare', 'fares', 'amount', 'billed', 'takings', 'turnover', 'money', 'paid']);
const MONEY_COLS = new Set(['amount', 'total', 'revenue', 'fare', 'sale', 'price', 'paid', 'payment', 'receipt', 'cost', 'value']);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** Grain words that are parts of a date: a breakdown by them is derived from a date column. */
const TIME_PARTS = new Set(['hour', 'weekday', 'month', 'week', 'quarter', 'year', 'day', 'date', 'time']);

const AVG_WORDS = /\b(average|avg|mean|median|rate|typical|percent|percentage|share)\b/;
const AVG_COLUMN = /(pct|rate|percent|ratio|avg|share|median)/i;
const ID_TOKENS = new Set(['id', 'key', 'guid', 'uuid', 'code', 'number', 'fips', 'geoid', 'pcc']);
const LABEL = /(name|title|label|nm)$/i;

function words(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/'s\b/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

const sing = (w: string) => nameTokens(w)[0] ?? w;

interface ColInfo {
  table: Table;
  col: Column;
  profile?: ColumnProfile;
  numeric: boolean;
  idLike: boolean;
  label: boolean;
}

function columns(schema: Schema, profiles: Map<string, TableProfile>): ColInfo[] {
  const out: ColInfo[] = [];
  for (const t of schema.tables) {
    for (const c of t.columns) {
      const p = profiles.get(t.name)?.columns.find((x) => x.column === c.name);
      const toks = nameTokens(c.name);
      const idLike = c.pk || !!c.references || toks.some((x) => ID_TOKENS.has(x)) || (p ? p.format === 'uuid' || (p.format === 'digits_fixed' && p.maxLen >= 4 && p.uniq > 0.5) : false);
      // Fixed-width digits of 4+ characters are codes (ZIP, FIPS); short ones (qty 1-5) are numbers.
      const code = !!p && p.format === 'digits_fixed' && p.maxLen >= 4;
      const numeric = p ? (p.inferredType === 'int' || p.inferredType === 'decimal' || (p.format === 'digits_fixed' && !code)) && !idLike && !code : (c.type === 'int' || c.type === 'decimal') && !idLike;
      const label = LABEL.test(c.name) || (!!p && p.format === 'free_text' && !idLike);
      out.push({ table: t, col: c, profile: p, numeric, idLike, label });
    }
  }
  return out;
}

/** How well a question word matches a name: 3 exact token, 2 token of a longer name, 1 fragment inside. */
function score(term: string, name: string): number {
  const toks = nameTokens(name);
  const variants = new Set([term, ...(SYNONYMS[term] ?? [])].map(sing));
  if (toks.some((t) => variants.has(t))) return toks.length === 1 ? 3 : 2;
  const flat = name.toLowerCase();
  for (const v of variants) if (v.length >= 4 && flat.includes(v)) return 1;
  return 0;
}

function bestTable(schema: Schema, term: string): Table | undefined {
  let best: { t: Table; s: number } | undefined;
  for (const t of schema.tables) {
    const s = score(term, t.name);
    if (s > 0 && (!best || s > best.s || (s === best.s && t.name < best.t.name))) best = { t, s };
  }
  return best?.t;
}

function idColumn(t: Table): Column | undefined {
  return (
    t.columns.find((c) => c.pk) ??
    t.columns.find((c) => {
      const toks = nameTokens(c.name);
      return toks.includes('id') && toks.some((x) => nameTokens(t.name).includes(x));
    }) ??
    t.columns.find((c) => /(^|_)(id|guid|uuid)$/i.test(c.name)) ??
    t.columns.find((c) => c.unique)
  );
}

function labelColumn(cols: ColInfo[], t: Table): Column | undefined {
  return cols.find((c) => c.table === t && LABEL.test(c.col.name))?.col ?? cols.find((c) => c.table === t && c.label)?.col;
}

type Role = 'measure' | 'grain';

/** Best column for a term in a role: measures want numbers, grain wants labels over codes over ids. */
function bestColumn(cols: ColInfo[], term: string, role: Role, preferTables: Set<string>, tableScore?: Map<string, number>): ColInfo | undefined {
  let best: { c: ColInfo; s: number } | undefined;
  for (const c of cols) {
    let s = score(term, c.col.name);
    if (!s) continue;
    if (role === 'measure') {
      if (!c.numeric) continue;
    } else {
      s += c.label ? 0.6 : c.idLike ? -0.6 : 0;
    }
    if (preferTables.has(c.table.name)) s += 0.3;
    s += 0.05 * (tableScore?.get(c.table.name) ?? 0);
    if (!best || s > best.s) best = { c, s };
  }
  return best?.c;
}

const bind = (c: ColInfo) => `${c.table.name}.${c.col.name}`;

const BREAK = new Set([
  'in', 'for', 'of', 'by', 'per', 'across', 'with', 'from', 'at', 'and', 'or', 'do', 'does', 'did', 'have', 'has', 'are', 'is', 'were', 'was', 'this',
  'that', 'next', 'on', 'during', 'since', 'before', 'after', 'into', 'to', 'about', 'under', 'through', 'within', 'between', 'via', 'among', 'than',
  'get', 'got', 'give', 'gave', 'bring', 'brings', 'brought', 'make', 'made', 'come', 'came', 'go', 'went',
]);

/** Words after a trigger, up to the next preposition/verb, as a phrase. */
function phraseAfter(w: string[], i: number, max = 3): number[] {
  const out: number[] = [];
  for (let j = i; j < w.length && out.length < max; j++) {
    if (BREAK.has(w[j])) break;
    out.push(j);
  }
  return out;
}

export async function draftMapping(question: string, schema: Schema, profiles: Map<string, TableProfile>, db?: QueryRunner): Promise<Mapping> {
  const w = words(question);
  // "each party's House candidates": the possessive word is what the question is broken out by.
  const possessive = new Set(
    question
      .toLowerCase()
      .replace(/[^a-z0-9\s']/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((x, i) => (/'s$/.test(x) ? i : -1))
      .filter((i) => i >= 0),
  );
  const used = new Set<number>();
  const cols = columns(schema, profiles);
  const q = question.toLowerCase();
  const mentionScore = new Map(schema.tables.map((t) => [t.name, Math.max(0, ...w.filter((x) => !STOP.has(x)).map((x) => score(sing(x), t.name)))]));
  const mentioned = new Set([...mentionScore].filter(([, v]) => v >= 2).map(([k]) => k));
  const m: Mapping = {
    status: 'draft',
    drafted_by: 'rules',
    measure: { concept: '', kind: 'count_distinct', status: 'absent' },
    entities: [],
    filters: [],
    grain: [],
  };

  // 0. Dates: "in 2022", "during January 2024", "since 2023", "before 2020" become a range on a
  // date column (bound once the measure's table is known).
  const dateRange: { op: FilterOp; value: string }[] = [];
  let dateWords = '';
  const pad = (n: number) => String(n).padStart(2, '0');
  for (let i = 0; i < w.length && !dateRange.length; i++) {
    if (!/^(19|20)\d{2}$/.test(w[i])) continue;
    const y = Number(w[i]);
    const mi = i > 0 ? MONTHS.indexOf(w[i - 1]) : -1;
    const pi = mi >= 0 ? i - 2 : i - 1;
    const prep = pi >= 0 ? w[pi] : '';
    const start = mi >= 0 ? `${y}-${pad(mi + 1)}-01` : `${y}-01-01`;
    const end = mi >= 0 ? (mi === 11 ? `${y + 1}-01-01` : `${y}-${pad(mi + 2)}-01`) : `${y + 1}-01-01`;
    if (prep === 'since') dateRange.push({ op: '>=', value: start });
    else if (prep === 'after') dateRange.push({ op: '>=', value: end });
    else if (prep === 'before') dateRange.push({ op: '<', value: start });
    else if (['in', 'during', 'for', 'of', 'throughout'].includes(prep)) dateRange.push({ op: '>=', value: start }, { op: '<', value: end });
    else continue; // "movies from 1995" is about the movie, not when something happened
    [i, mi >= 0 ? i - 1 : -1, pi].filter((x) => x >= 0).forEach((x) => used.add(x));
    dateWords = [mi >= 0 ? w[i - 1] : '', w[i]].filter(Boolean).join(' ');
  }

  const ties = new Map<Filter, { col: ColInfo; raw: string }[]>();
  // 1. Values: words or two-word phrases equal to a value in a small text column become filters.
  if (db) {
    const phrases: { text: string; idx: number[] }[] = [];
    // The last word is usually a verb ("...each tier open?"), unless it's capitalised ("...in Connecticut?").
    const lastWord = question.trim().replace(/[^A-Za-z0-9]+$/, '').split(/\s+/).pop() ?? '';
    const upto = /^[A-Z]/.test(lastWord) ? w.length : w.length - 1;
    for (let i = 0; i < upto; i++) {
      if (used.has(i)) continue;
      if (!STOP.has(w[i])) phrases.push({ text: w[i], idx: [i] });
      if (i + 1 < upto && !used.has(i + 1)) phrases.push({ text: `${w[i]} ${w[i + 1]}`, idx: [i, i + 1] });
    }
    const hits = new Map<string, { col: ColInfo; raw: string; rank: number }[]>();
    // two-letter codes typed in capitals ("in CT", "NY customers") are values worth looking up
    const codes = new Set((question.match(/\b[A-Z]{2}\b/g) ?? []).map((x) => x.toLowerCase()));
    const list = phrases.filter((x) => x.text.length >= 3 || codes.has(x.text));
    if (list.length) {
      const inList = list.map((x) => `'${x.text.replace(/'/g, "''")}'`).join(',');
      for (const c of cols) {
        const p = c.profile;
        if (!p || p.distinct === 0 || p.distinct > 1000 || ['email', 'uuid', 'digits', 'digits_fixed', 'decimal', 'date'].includes(p.format)) continue;
        const v = `lower(trim(CAST(${qi(c.col.name)} AS VARCHAR)))`;
        const rows = await db.all(`SELECT ${v} AS v, min(trim(CAST(${qi(c.col.name)} AS VARCHAR))) AS raw FROM ${qi(c.table.name)} WHERE ${v} IN (${inList}) GROUP BY 1 ORDER BY 1`);
        for (const r of rows) {
          // prefer a column in a table the question names, then one whose name the question uses
          const rank = (mentioned.has(c.table.name) ? 2 : 0) + (w.some((x) => !STOP.has(x) && score(sing(x), c.col.name) > 0) ? 1 : 0);
          const k = String(r.v);
          hits.set(k, [...(hits.get(k) ?? []), { col: c, raw: String(r.raw), rank }]);
        }
      }
    }
    for (const p of [...list].sort((a, b) => b.idx.length - a.idx.length)) {
      const h = hits.get(p.text);
      if (!h || p.idx.some((i) => used.has(i))) continue;
      const best = [...h].sort((a, b) => b.rank - a.rank)[0];
      p.idx.forEach((i) => used.add(i));
      const f: Filter = { concept: best.raw, binding: bind(best.col), status: 'bound', op: '=', value: best.raw, applied: true };
      m.filters.push(f);
      if (h.filter((x) => x.rank === best.rank).length > 1) ties.set(f, h.filter((x) => x.rank === best.rank));
    }
    // A name typed short ("from JFK", "in Brooklyn") can be one word of a stored value ("JFK Airport").
    // Only for capitalised words, and only when exactly one value anywhere contains that word.
    const original = question.replace(/'s\b/g, '').replace(/[^A-Za-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean);
    for (let i = 1; i < Math.min(original.length, w.length); i++) {
      if (used.has(i) || !/^[A-Z]/.test(original[i]) || w[i].length < 2 || STOP.has(w[i])) continue;
      const x = w[i].replace(/'/g, "''");
      const found: { col: ColInfo; raw: string }[] = [];
      for (const c of cols) {
        const p = c.profile;
        if (!p || p.distinct === 0 || p.distinct > 1000 || !['free_text', 'code'].includes(p.format)) continue;
        const v = `lower(trim(CAST(${qi(c.col.name)} AS VARCHAR)))`;
        const rows = await db.all(
          `SELECT DISTINCT trim(CAST(${qi(c.col.name)} AS VARCHAR)) AS raw FROM ${qi(c.table.name)} WHERE ${v} LIKE '${x} %' OR ${v} LIKE '% ${x}' OR ${v} LIKE '% ${x} %' ORDER BY 1 LIMIT 3`,
        );
        for (const r of rows) found.push({ col: c, raw: String(r.raw) });
        if (found.length > 1) break;
      }
      if (found.length !== 1) continue;
      used.add(i);
      m.filters.push({ concept: found[0].raw, binding: bind(found[0].col), status: 'bound', op: '=', value: found[0].raw, applied: true });
    }
  }

  // 2. Grain: "by / per / each / across / which X". Try the phrase's words from the last one back.
  const grainAt: number[][] = [];
  for (let i = 0; i < w.length - 1; i++) {
    // "per 1,000 people", "per 100k residents" is a rate, not a breakdown: it has to be worked out.
    if (w[i] === 'per' && /^\d/.test(w[i + 1])) {
      const idx = [i, ...phraseAfter(w, i + 1, 4)].filter((j) => !used.has(j));
      const text = question.match(/per\s+[\d,.]+\s*k?\s+\w+/i)?.[0] ?? idx.map((j) => w[j]).join(' ');
      m.entities.push({ concept: text, status: 'derivable' });
      idx.forEach((j) => used.add(j));
      continue;
    }
    if (['by', 'per', 'each', 'across'].includes(w[i]) || (i === 0 && w[i] === 'which')) grainAt.push(phraseAfter(w, i + 1).filter((j) => !used.has(j)));
  }
  const timeGrain: Concept[] = [];
  for (const idx of grainAt) {
    const terms = idx.filter((j) => !STOP.has(w[j]));
    const timeWord = idx.map((j) => w[j]).map(sing).find((x) => TIME_PARTS.has(x));
    // "by month", "each hour of the day": a part of a date, unless a column is literally named for it
    if (timeWord && !cols.some((c) => nameTokens(c.col.name).includes(timeWord))) {
      const g: Concept = { concept: timeWord, status: 'derivable' };
      idx.forEach((j) => used.add(j));
      m.grain.push(g);
      timeGrain.push(g);
      continue;
    }
    if (!terms.length) continue;
    let found: Concept | undefined;
    let foundScore = 0;
    const possessed = terms.some((j) => possessive.has(j));
    // A column named with every word of the phrase ("billing country" -> billing_country) is it.
    if (!possessed && terms.length >= 2) {
      const want = terms.map((j) => sing(w[j]));
      const full = cols.filter((c) => want.every((x) => nameTokens(c.col.name).includes(x)));
      const pick = full.find((c) => c.label) ?? full.find((c) => !c.idLike) ?? full[0];
      if (pick) {
        found = { concept: want.join(' '), binding: bind(pick), status: 'bound' };
        foundScore = Infinity;
      }
    }
    // English puts the head last: "committee type" is a type (of committee), not a committee.
    // When the earlier words name a table and the last word names a column in it, that column is the grain.
    // ...and when the head word is itself a table with a label ("film category" -> category.name), that label.
    if (foundScore !== Infinity && !possessed && terms.length >= 2) {
      const head = sing(w[terms[terms.length - 1]]);
      const ht = bestTable(schema, head);
      const hl = ht && score(head, ht.name) === 3 ? labelColumn(cols, ht) : undefined;
      if (ht && hl) {
        found = { concept: terms.map((x) => sing(w[x])).join(' '), binding: `${ht.name}.${hl.name}`, status: 'bound' };
        foundScore = Infinity;
      }
    }
    if (foundScore !== Infinity && !possessed && terms.length >= 2) {
      const head = sing(w[terms[terms.length - 1]]);
      const modTables = new Set(
        terms
          .slice(0, -1)
          .flatMap((j) => schema.tables.filter((t) => score(sing(w[j]), t.name) >= 2))
          .map((t) => t.name),
      );
      const c = modTables.size ? bestColumn(cols.filter((x) => modTables.has(x.table.name)), head, 'grain', modTables, mentionScore) : undefined;
      if (c) {
        found = { concept: terms.map((x) => sing(w[x])).join(' '), binding: bind(c), status: 'bound' };
        foundScore = Infinity;
      }
    }
    const order = possessed ? terms.filter((j) => possessive.has(j)) : [...terms].reverse();
    for (const j of foundScore === Infinity ? [] : order) {
      const term = sing(w[j]);
      const c = bestColumn(cols, term, 'grain', mentioned, mentionScore);
      const t = bestTable(schema, term);
      const cs = c ? score(term, c.col.name) : 0;
      const ts = t ? score(term, t.name) : 0;
      if (Math.max(cs, ts) <= foundScore) continue;
      if (c && cs >= ts) {
        found = { concept: terms.map((x) => sing(w[x])).join(' '), binding: bind(c), status: 'bound' };
      } else if (t) {
        const col = labelColumn(cols, t) ?? idColumn(t);
        found = { concept: term, binding: col ? `${t.name}.${col.name}` : t.name, status: 'bound' };
      }
      foundScore = Math.max(cs, ts);
    }
    terms.forEach((j) => used.add(j));
    m.grain.push(found ?? { concept: terms.map((x) => w[x]).join(' '), status: 'absent' });
  }

  // A value found in two equally likely columns goes to the one in the table the grain sits in.
  for (const [f, options] of ties) {
    const gt = new Set(m.grain.map((g) => g.binding?.split('.')[0]));
    const pick = options.find((o) => gt.has(o.col.table.name));
    if (pick) {
      f.binding = bind(pick.col);
      f.concept = f.value = pick.raw;
    }
  }

  // 3. Measure.
  const avgHint = AVG_WORDS.test(q);
  const setColumnMeasure = (c: ColInfo, concept: string) => {
    const kind: MeasureKind = avgHint || AVG_COLUMN.test(c.col.name) ? 'avg' : 'sum';
    m.measure = { concept, kind, status: 'bound', binding: bind(c) };
  };
  const setTableMeasure = (t: Table, concept: string) => {
    const id = idColumn(t);
    m.measure = { concept, kind: id ? 'count_distinct' : 'count', status: 'bound', binding: id ? `${t.name}.${id.name}` : t.name };
  };
  const tryTerms = (idx: number[], preferColumn: boolean): boolean => {
    const terms = idx.filter((j) => !used.has(j) && !STOP.has(w[j]) && !FILTER_WORDS.has(w[j]));
    for (const j of [...terms].reverse()) {
      const term = sing(w[j]);
      const c = bestColumn(cols, term, 'measure', mentioned, mentionScore);
      const t = bestTable(schema, term);
      if (c && (preferColumn || !t)) {
        setColumnMeasure(c, terms.map((x) => sing(w[x])).join(' '));
      } else if (t) {
        setTableMeasure(t, term);
      } else continue;
      terms.forEach((x) => used.add(x));
      return true;
    }
    // nothing matched: the measure is absent, named by the phrase
    if (terms.length) {
      m.measure = { concept: terms.map((x) => w[x]).join(' '), kind: avgHint ? 'avg' : 'sum', status: 'absent' };
      terms.forEach((x) => used.add(x));
      return true;
    }
    return false;
  };
  const at = (re: RegExp) => {
    const mm = q.replace(/'s\b/g, '').match(re);
    if (!mm) return -1;
    const before = words(q.replace(/'s\b/g, '').slice(0, mm.index! + mm[0].length));
    return before.length;
  };
  let done = false;
  const howMany = at(/\bhow many\b/);
  const howMuch = at(/\bhow much\b/);
  const whatIs = at(/\bwhat(?: is|'s| are| was| were)(?: the)?\b/);
  const total = at(/\b(?:total|average|avg|mean|median|sum of|number of)\b/);
  if (w[0] === 'does') done = tryTerms(phraseAfter(w, 1), true);
  if (!done && howMany >= 0) done = tryTerms(phraseAfter(w, howMany), false);
  if (!done && total >= 0) done = tryTerms(phraseAfter(w, total), true);
  if (!done && whatIs >= 0) done = tryTerms(phraseAfter(w, whatIs), true);
  if (!done && howMuch >= 0) {
    // "how much have candidates raised": the amount is named by the verb or a money word
    const verb = w.findIndex((x) => ['raised', 'raise', 'spent', 'spend', 'earned', 'earn', 'cost', 'paid', 'sold'].includes(x));
    const c = verb >= 0 ? bestColumn(cols, sing(w[verb]), 'measure', mentioned) : undefined;
    if (c) {
      setColumnMeasure(c, w[verb]);
      done = true;
    } else done = tryTerms(phraseAfter(w, howMuch), true);
  }
  if (!done && w[0] === 'which') {
    // "which firmware versions are our devices running": count the other thing the question names
    for (let j = 0; j < w.length && !done; j++) {
      if (used.has(j) || STOP.has(w[j])) continue;
      const t = bestTable(schema, sing(w[j]));
      if (t) {
        setTableMeasure(t, sing(w[j]));
        used.add(j);
        done = true;
      }
    }
  }
  if (!done) m.measure = { concept: 'rows', kind: 'count', status: 'absent' };

  // Money: "total sales", "how much did we make", "revenue" ask for an amount, summed.
  // If the measure isn't already a money column, use the best amount column instead of a row count.
  const isMoney = (c: ColInfo) => c.numeric && nameTokens(c.col.name).some((t) => MONEY_COLS.has(t));
  const moneyWord = w.find((x, i) => MONEY_WORDS.has(x) && !m.grain.some((g) => g.concept.split(' ').includes(sing(x))) && i >= 0);
  const current = cols.find((c) => bind(c) === m.measure.binding);
  if ((moneyWord || howMuch >= 0) && howMany < 0 && !(current && isMoney(current))) {
    const mt = m.measure.binding?.split('.')[0];
    const moneyTables = new Set(w.filter((x) => MONEY_WORDS.has(x)).flatMap((x) => schema.tables.filter((t) => score(sing(x), t.name) >= 2).map((t) => t.name)));
    let best: { c: ColInfo; s: number } | undefined;
    for (const c of cols) {
      if (!isMoney(c)) continue;
      const toks = nameTokens(c.col.name);
      let s = 0;
      if (c.table.name === mt) s += 2;
      if (moneyTables.has(c.table.name)) s += 2;
      if (mentioned.has(c.table.name)) s += 1;
      if (w.some((x) => !STOP.has(x) && toks.includes(sing(x)))) s += 2;
      if (toks.includes('total') || toks.includes('amount')) s += 1;
      if (toks.includes('unit')) s -= 1;
      if (!best || s > best.s) best = { c, s };
    }
    if (best) setColumnMeasure(best.c, moneyWord ?? 'amount');
  }

  // Bind the date range, and the date a time-part grain is derived from, to the measure's table.
  const dateCol = (() => {
    const mt = m.measure.binding?.split('.')[0];
    const ds = cols.filter((c) => c.table.name === mt && (c.profile ? c.profile.format === 'date' : c.col.type === 'date' || c.col.type === 'timestamp'));
    return ds.find((c) => w.some((x) => !STOP.has(x) && nameTokens(c.col.name).includes(sing(x)))) ?? ds.find((c) => /date|time|created|at$/i.test(c.col.name)) ?? ds[0];
  })();
  for (const r of dateRange) {
    m.filters.push(dateCol ? { concept: dateWords, binding: bind(dateCol), status: 'bound', op: r.op, value: r.value, applied: true } : { concept: dateWords, status: 'absent' });
    if (!dateCol) break;
  }
  for (const g of timeGrain) if (dateCol) g.from = bind(dateCol);

  // 4. Anything left that names a table or column is an entity; known concepts that match nothing are absent.
  const seen = new Set([m.measure.concept, ...m.grain.map((g) => g.concept), ...m.filters.map((f) => f.concept.toLowerCase())]);
  for (let i = 0; i < w.length; i++) {
    if (used.has(i)) continue;
    const term = sing(w[i]);
    if (STOP.has(w[i]) || STOP.has(term) || term.length < 3 || seen.has(term)) continue;
    seen.add(term);
    if (FILTER_WORDS.has(w[i])) {
      const mt = m.measure.binding?.split('.')[0];
      const c = cols.find((x) => x.table.name === mt && score(w[i], x.col.name) > 0) ?? cols.find((x) => score(w[i], x.col.name) > 0);
      m.filters.push(
        c
          ? ({ concept: w[i], binding: bind(c), status: 'bound', note: `what counts as ${w[i]} is yours to define` } as Filter)
          : { concept: w[i], status: 'absent' },
      );
      continue;
    }
    const t = bestTable(schema, term);
    const mt = m.measure.binding?.split('.')[0];
    if (t && t.name !== mt && !m.grain.some((g) => g.binding?.startsWith(`${t.name}.`))) m.entities.push({ concept: term, binding: t.name, status: 'bound' });
    else if (!t && SYNONYMS[term] !== undefined && !cols.some((c) => score(term, c.col.name) > 0)) m.entities.push({ concept: term, status: 'absent' });
  }
  // 5. Words the reading doesn't account for. "Population density" bound to a population column leaves
  // "density" behind; the person should see that before confirming, not after a yes.
  const bound = [m.measure, ...m.entities, ...m.filters, ...m.grain].filter((c) => c.status === 'bound' && c.binding);
  const values = m.filters.map((f) => String(f.value ?? '').toLowerCase()).join(' ');
  const covers = (word: string) => {
    const t = sing(word);
    if (values.includes(word)) return true;
    for (const c of [m.measure, ...m.entities, ...m.filters, ...m.grain]) {
      const parts = c.concept.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      // a missing or worked-out part is already on screen as such; a one-word concept is what got bound
      if (c.status !== 'bound' && parts.includes(word)) return true;
      if (c.status === 'bound' && parts.length === 1 && sing(parts[0]) === t) return true;
    }
    return bound.some((c) => c.binding!.split('.').some((name) => score(t, name) > 0));
  };
  const unused = [...new Set(w.filter((x, i) => x.length >= 3 && !STOP.has(x) && !/^\d+$/.test(x) && !MONTHS.includes(x) && !(used.has(i) && dateWords.includes(x)) && !covers(x)))];
  if (unused.length) m.unused_words = unused;
  return m;
}
