// Ask instead of guessing. When the draft's pick for a part of the reading isn't clearly better
// than the alternatives, return up to three multiple-choice questions, each option backed by real
// sample values from the data. An answer edits the draft; nothing gets a verdict until the reading
// is confirmed, same as before. (Pattern: generate questions where confidence is low, measure
// confidence before and after; aws-samples/sample-agentic-data-ingestion, docs/AGENTS.md.)
import { nameTokens } from './links.js';
import type { Concept, Filter, FilterOp, Mapping, MeasureKind } from './mapping.js';
import type { TableProfile } from './profile.js';
import { qi, type QueryRunner } from './runner.js';
import type { Column, Schema, Table } from './schema.js';

export type Slot = 'measure' | 'grain' | 'filter';

export interface ClarifyOption {
  /** what choosing it does to the reading */
  set: { measure?: Mapping['measure']; grain?: Concept; filters?: Filter[] };
  /** short plain label: "count rows in rental", "sum of payment.amount" */
  label: string;
  /** a few real values, so the person can recognise the column */
  samples: string[];
}

export interface ClarifyQuestion {
  slot: Slot;
  /** the words in the question this is about */
  about: string;
  options: ClarifyOption[];
  /** index of the option the draft already picked, if any */
  picked?: number;
}

const STOP = new Set(['how', 'many', 'much', 'what', 'which', 'who', 'is', 'are', 'the', 'a', 'an', 'of', 'do', 'does', 'did', 'we', 'our', 'have', 'has', 'had', 'in', 'on', 'for', 'and', 'or', 'to', 'by', 'per', 'each', 'every', 'with', 'from', 'at', 'there', 'most', 'least', 'top', 'total', 'average', 'avg', 'mean', 'number', 'count', 'get', 'gets', 'been', 'give', 'me', 'can', 'you', 'want', 'see', 'i', 'it', 'its', 'that', 'this', 'than', 'more', 'less', 'between', 'during', 'since', 'before', 'after', 'into', 'all', 's', 'your', 'took', 'came']);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const TIME_PARTS = new Set(['hour', 'weekday', 'month', 'week', 'quarter', 'year', 'day']);
const AVG = /\b(average|avg|mean|typical)\b/;
const MONEY = /\b(revenue|sales?|payments?|made|make|earn(ed|ings)?|collect(ed)?|income|spen[dt]|fares?|tolls?|amount|took in|bill(ed)?|cost|paid)\b/;
// Words people use for a thing whose column is named for how it's measured.
const ALSO: Record<string, string[]> = {
  length: ['milliseconds', 'duration', 'length', 'minutes', 'seconds', 'ms'],
  duration: ['milliseconds', 'duration', 'length', 'minutes', 'seconds'],
  people: ['passenger', 'guest', 'occupant', 'person', 'member'],
  person: ['passenger', 'guest', 'occupant', 'person', 'member'],
  toll: ['toll'],
};

const pad = (n: number) => String(n).padStart(2, '0');

function words(q: string): string[] {
  return q.toLowerCase().replace(/'s\b/g, '').replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean);
}
const sing = (w: string) => nameTokens(w)[0] ?? w;
/** a word and the ways it shows up in names: rented -> rent, tagging -> tag */
function stems(w: string): string[] {
  const s = sing(w);
  const out = new Set([w, s, ...(ALSO[s] ?? [])]);
  for (const suf of ['ing', 'ed', 'er', 's']) if (s.endsWith(suf) && s.length - suf.length >= 3) out.add(s.slice(0, -suf.length));
  if (/(.)\1$/.test([...out].pop()!)) out.add([...out].pop()!.slice(0, -1)); // tagg -> tag
  return [...out];
}
/** 3 exact token, 2 token of a longer name, 1 a 4+ letter fragment inside */
function match(word: string, name: string): number {
  const toks = nameTokens(name);
  let best = 0;
  for (const v of stems(word)) {
    if (toks.includes(v)) best = Math.max(best, toks.length === 1 ? 3 : 2);
    else if (v.length >= 4 && name.toLowerCase().includes(v)) best = Math.max(best, 1);
  }
  return best;
}

interface Col {
  t: Table;
  c: Column;
  p?: TableProfile['columns'][number];
}
const bind = (x: Col) => `${x.t.name}.${x.c.name}`;
const isNumeric = (x: Col) => (x.p ? x.p.inferredType === 'int' || x.p.inferredType === 'decimal' || x.p.format === 'decimal' || x.p.format === 'digits' : x.c.type === 'int' || x.c.type === 'decimal');
const isIdName = (c: Column) => c.pk || !!c.references || /(^|_)id$|Id$|ID$/.test(c.name) || nameTokens(c.name).some((t) => ['id', 'key', 'uuid', 'guid'].includes(t));
const isLabel = (x: Col) => /(name|title|label)$/i.test(x.c.name) || (!!x.p && x.p.format === 'free_text');
const isDate = (x: Col) => (x.p ? x.p.format === 'date' : x.c.type === 'date' || x.c.type === 'timestamp');
/** unix seconds stored as a number, in a column named for time */
const isEpoch = (x: Col) => !!x.p && x.p.format === 'digits' && x.p.minLen >= 9 && x.p.maxLen <= 10 && /time|stamp|date|_at$/i.test(x.c.name);

function idOf(t: Table, cols: Col[]): Col | undefined {
  const mine = cols.filter((x) => x.t === t);
  return mine.find((x) => x.c.pk) ?? mine.find((x) => isIdName(x.c) && nameTokens(x.c.name).some((k) => nameTokens(t.name).includes(k))) ?? mine.find((x) => (x.p?.uniq ?? 0) >= 0.98 && isIdName(x.c));
}
function labelOf(t: Table, cols: Col[]): Col | undefined {
  return cols.find((x) => x.t === t && /(name|title|label)$/i.test(x.c.name)) ?? cols.find((x) => x.t === t && isLabel(x));
}

async function samples(db: QueryRunner | undefined, x: Col, n = 3): Promise<string[]> {
  if (!db || !x.p) return [];
  const rows = await db.all(`SELECT DISTINCT CAST(${qi(x.c.name)} AS VARCHAR) AS v FROM ${qi(x.t.name)} WHERE ${qi(x.c.name)} IS NOT NULL AND trim(CAST(${qi(x.c.name)} AS VARCHAR)) <> '' ORDER BY 1 LIMIT ${n}`);
  return rows.map((r) => String(r.v).slice(0, 40));
}

/** Date ranges people type: "in 2022", "month 2022", "between 2022 and 2023", "March and June 2024", "January 10 to January 20, 2024". */
export function dateRange(q: string): { from: string; to: string; words: string } | undefined {
  const s = q.toLowerCase().replace(/,/g, ' ');
  const mon = `(${MONTHS.join('|')})`;
  let m = s.match(new RegExp(`${mon}\\s+(\\d{1,2})\\s+(?:to|through|until|-)\\s+${mon}\\s+(\\d{1,2})\\s+((?:19|20)\\d\\d)`));
  if (m) {
    const y = Number(m[5]);
    const end = new Date(Date.UTC(y, MONTHS.indexOf(m[3]), Number(m[4]) + 1));
    return { from: `${y}-${pad(MONTHS.indexOf(m[1]) + 1)}-${pad(Number(m[2]))}`, to: end.toISOString().slice(0, 10), words: m[0] };
  }
  m = s.match(new RegExp(`(?:between|from)\\s+${mon}\\s+(?:and|to|through)\\s+${mon}\\s+((?:19|20)\\d\\d)`));
  if (m) {
    const y = Number(m[3]);
    const e = MONTHS.indexOf(m[2]) + 1;
    return { from: `${y}-${pad(MONTHS.indexOf(m[1]) + 1)}-01`, to: e === 12 ? `${y + 1}-01-01` : `${y}-${pad(e + 1)}-01`, words: m[0] };
  }
  m = s.match(/(?:between|from)\s+((?:19|20)\d\d)\s+(?:and|to|through)\s+((?:19|20)\d\d)/);
  if (m) return { from: `${m[1]}-01-01`, to: `${Number(m[2]) + 1}-01-01`, words: m[0] };
  m = s.match(new RegExp(`${mon}\\s+((?:19|20)\\d\\d)`));
  if (m) {
    const y = Number(m[2]);
    const i = MONTHS.indexOf(m[1]) + 1;
    return { from: `${y}-${pad(i)}-01`, to: i === 12 ? `${y + 1}-01-01` : `${y}-${pad(i + 1)}-01`, words: m[0] };
  }
  m = s.match(/(?:\bin|\bduring|\bfor|\bof|\bthroughout|\bmonth|\bweek|\bquarter|\bday|^)\s*((?:19|20)\d\d)\b/);
  if (m) return { from: `${m[1]}-01-01`, to: `${Number(m[1]) + 1}-01-01`, words: m[0].trim() };
  return undefined;
}

/** "more than 2 people", "at least 5 seats", "under 10 minutes" */
function comparison(q: string): { op: FilterOp; value: string; noun: string } | undefined {
  const m = q.toLowerCase().match(/\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most)\s+(\d+(?:\.\d+)?)\s+([a-z]+)/);
  if (!m) return undefined;
  const op: FilterOp = { 'more than': '>', 'greater than': '>', over: '>', above: '>', 'at least': '>=', 'fewer than': '<', 'less than': '<', under: '<', below: '<', 'at most': '<=' }[m[1]] as FilterOp;
  return { op, value: m[2], noun: m[3] };
}

const NOT_HERE = (slot: Slot, about: string, kind: MeasureKind): ClarifyOption =>
  slot === 'measure'
    ? { set: { measure: { concept: about, status: 'absent', kind } }, label: 'not in these tables', samples: [] }
    : { set: { grain: { concept: about, status: 'absent' } }, label: 'not in these tables', samples: [] };

/**
 * Up to three questions for the parts of a drafted reading the rules weren't sure about.
 * `draft` is the rule-based draft for the same question.
 */
export async function clarifyQuestions(question: string, schema: Schema, profiles: Map<string, TableProfile>, draft: Mapping, db?: QueryRunner): Promise<ClarifyQuestion[]> {
  const w = words(question);
  const content = w.filter((x) => !STOP.has(x) && !/^\d+$/.test(x) && !MONTHS.includes(x));
  const cols: Col[] = schema.tables.flatMap((t) => t.columns.map((c) => ({ t, c, p: profiles.get(t.name)?.columns.find((x) => x.column === c.name) })));
  const out: ClarifyQuestion[] = [];
  const q = question.toLowerCase();
  const avg = AVG.test(q);
  const money = MONEY.test(q);
  const trig = q.match(/\b(?:by|per|each|for each|across)\s+([a-z ]+?)(?:\?|$|\s+(?:in|for|from|during|between|since|with|and|\d)\b)/) ?? q.match(/^(?:which|what(?:'s| is)?(?: our)?(?: the)?)\s+(?:most\s+\w+\s+)?([a-z]+)/) ?? q.match(/\bmost\s+(?:\w+\s+)?([a-z]+)\s*\??$/);
  const phrase = trig ? words(trig[1]).filter((x) => !STOP.has(x)) : [];
  // What's counted is named by the other words: "which FILM gets RENTED the most" counts rentals.
  const measureWords = content.filter((x) => !phrase.includes(x));
  const namesATable = measureWords.some((x) => schema.tables.some((t) => match(x, t.name) === 3));
  const countish = !money && !avg && (/\bhow many\b|\bmost\b|\bnumber of\b|\bcount\b/.test(q) || namesATable);

  // ----- what it counts
  {
    const opts: { o: ClarifyOption; s: number }[] = [];
    const kind: MeasureKind = avg ? 'avg' : money ? 'sum' : countish ? 'count_distinct' : 'sum';
    if (countish) {
      for (const t of schema.tables) {
        const s = Math.max(0, ...measureWords.map((x) => match(x, t.name)));
        const id = idOf(t, cols);
        if (s && id) opts.push({ o: { set: { measure: { concept: t.name, status: 'bound', binding: bind(id), kind: 'count_distinct' } }, label: `count of ${t.name} (${id.c.name})`, samples: await samples(db, id) }, s: s + 0.5 });
        // the same thing counted where it's referenced: film_actor.film_id for "most films"
        for (const x of cols.filter((x) => s && x.t !== t && isIdName(x.c) && measureWords.some((y) => match(y, x.c.name) >= 2 && match(y, t.name) >= 2))) {
          if (!opts.some((o) => o.o.set.measure?.binding === bind(x))) opts.push({ o: { set: { measure: { concept: t.name, status: 'bound', binding: bind(x), kind: 'count_distinct' } }, label: `count of ${x.c.name} in ${x.t.name}`, samples: await samples(db, x) }, s: s + 0.4 });
        }
      }
    } else {
      for (const x of cols.filter((x) => isNumeric(x) && !isIdName(x.c))) {
        const s = Math.max(0, ...measureWords.map((y) => match(y, x.c.name)));
        const moneyCol = /amount|total|price|fare|toll|revenue|cost|paid|sale/i.test(x.c.name);
        if (s || (money && moneyCol)) opts.push({ o: { set: { measure: { concept: x.c.name, status: 'bound', binding: bind(x), kind } }, label: `${kind === 'avg' ? 'average' : 'sum'} of ${bind(x)}`, samples: await samples(db, x) }, s: s + (money && moneyCol ? 1 : 0) });
      }
    }
    opts.sort((a, b) => b.s - a.s || a.o.label.localeCompare(b.o.label));
    const top = opts.filter((o) => o.s > 0).slice(0, 3);
    // Nothing here matches the words, but the draft bound something anyway: offer its pick or "not here".
    if (!top.length && draft.measure.status === 'bound' && !countish) {
      top.push({ o: { set: { measure: { ...draft.measure } }, label: `${draft.measure.kind === 'avg' ? 'average' : draft.measure.kind} of ${draft.measure.binding}`, samples: [] }, s: 0 });
    }
    const unsure = draft.measure.status !== 'bound' || top.length > 1 && top[0].s - top[1].s < 1 || (top.length && !top.some((o) => o.o.set.measure?.binding === draft.measure.binding));
    if (top.length && unsure) {
      const about = content.find((x) => top.some((o) => match(x, o.o.set.measure!.binding!) > 0)) ?? draft.measure.concept;
      const options = [...top.map((x) => x.o), NOT_HERE('measure', about, kind)];
      const picked = options.findIndex((o) => o.set.measure?.binding === draft.measure.binding && o.set.measure?.status === draft.measure.status);
      out.push({ slot: 'measure', about, options, ...(picked >= 0 ? { picked } : {}) });
    }
  }

  // ----- what it's broken out by
  {
    if (phrase.length) {
      const head = phrase[phrase.length - 1];
      const about = phrase.join(' ');
      const opts: { o: ClarifyOption; s: number }[] = [];
      const add = async (x: Col, s: number) => {
        if (!opts.some((o) => o.o.set.grain?.binding === bind(x))) opts.push({ o: { set: { grain: { concept: about, status: 'bound', binding: bind(x) } }, label: bind(x), samples: await samples(db, x) }, s });
      };
      if (TIME_PARTS.has(sing(head))) {
        const dates = cols.filter((x) => isDate(x) && x.t.name === draft.measure.binding?.split('.')[0]);
        for (const d of dates.slice(0, 2)) opts.push({ o: { set: { grain: { concept: sing(head), status: 'derivable', from: bind(d) } }, label: `${sing(head)}, worked out from ${bind(d)}`, samples: await samples(db, d) }, s: 3 });
      }
      for (const t of schema.tables) {
        const s = Math.max(...phrase.map((x) => match(x, t.name)));
        if (s >= 2 || (s === 1 && phrase.length === 1)) {
          const l = labelOf(t, cols);
          const id = idOf(t, cols);
          if (l) await add(l, s + 0.5);
          if (id) await add(id, s + 0.3);
        }
      }
      for (const x of cols.filter((x) => !isNumeric(x) || isIdName(x.c))) {
        const all = phrase.every((p) => match(p, x.c.name) > 0 || match(p, x.t.name) > 0);
        const s = match(head, x.c.name);
        if (s >= 2 || (all && s > 0)) await add(x, s + (all ? 1 : 0));
      }
      opts.sort((a, b) => b.s - a.s || a.o.label.localeCompare(b.o.label));
      const top = opts.slice(0, 3);
      const g = draft.grain[0];
      const unsure = !g || g.status !== 'bound' || top.length > 1 && top[0].s - top[1].s < 1 || !top.some((o) => o.o.set.grain?.binding === g.binding);
      if (unsure) {
        const options = [...top.map((x) => x.o), NOT_HERE('grain', about, 'count')];
        const picked = g ? options.findIndex((o) => o.set.grain?.binding === g.binding && o.set.grain?.status === g.status) : -1;
        out.push({ slot: 'grain', about, options, ...(picked >= 0 ? { picked } : {}) });
      }
    }
  }

  // ----- which filter
  {
    const r = dateRange(question);
    const c = comparison(question);
    const mt = draft.measure.binding?.split('.')[0];
    if (r) {
      const rank = (x: Col) => (x.t.name === mt ? 4 : 0) + Math.max(0, ...measureWords.map((y) => match(y, x.t.name))) + (/date|time/i.test(x.c.name) ? 0.5 : 0) - (/update|modified|created/i.test(x.c.name) ? 1 : 0);
      const dates = cols.filter((x) => isDate(x) || isEpoch(x)).sort((a, b) => rank(b) - rank(a) || bind(a).localeCompare(bind(b)));
      const options: ClarifyOption[] = [];
      for (const d of dates.slice(0, 3)) {
        const v = (iso: string) => (isEpoch(d) ? String(Date.parse(`${iso}T00:00:00Z`) / 1000) : iso);
        options.push({
          set: { filters: [{ concept: r.words, status: 'bound', binding: bind(d), op: '>=', value: v(r.from), applied: true }, { concept: r.words, status: 'bound', binding: bind(d), op: '<', value: v(r.to), applied: true }] },
          label: `${bind(d)} from ${r.from} up to ${r.to}`,
          samples: await samples(db, d),
        });
      }
      const already = draft.filters.some((f) => f.op === '>=' && options.some((o) => o.set.filters![0].binding === f.binding));
      if (options.length && (options.length > 1 || !already) && out.length < 3) out.push({ slot: 'filter', about: r.words, options });
    } else if (c) {
      const options: ClarifyOption[] = [];
      for (const x of cols.filter((x) => isNumeric(x) && !isIdName(x.c) && match(c.noun, x.c.name) > 0).slice(0, 3)) {
        options.push({ set: { filters: [{ concept: `${c.op} ${c.value} ${c.noun}`, status: 'bound', binding: bind(x), op: c.op, value: c.value, applied: true }] }, label: `${bind(x)} ${c.op} ${c.value}`, samples: await samples(db, x) });
      }
      if (options.length && out.length < 3) out.push({ slot: 'filter', about: `${c.op} ${c.value} ${c.noun}`, options });
    }
  }
  return out.slice(0, 3);
}

/** Apply chosen options to a draft. A filter answer replaces filters on the same words. */
export function applyAnswers(draft: Mapping, answers: { q: ClarifyQuestion; option: number }[]): Mapping {
  const m: Mapping = { ...draft, measure: { ...draft.measure }, grain: [...draft.grain], filters: [...draft.filters], entities: [...draft.entities], drafted_by: 'person' };
  for (const { q, option } of answers) {
    const o = q.options[option];
    if (!o) continue;
    if (o.set.measure) m.measure = o.set.measure;
    if (o.set.grain) m.grain = [o.set.grain, ...m.grain.slice(1)];
    if (o.set.filters) {
      const cols = new Set(o.set.filters.map((f) => f.binding));
      // a date answer replaces the draft's own guess at the same range
      const dateWords = new Set(q.about.toLowerCase().split(/\W+/));
      m.filters = [
        ...m.filters.filter(
          (f) =>
            !(f.op && ['>=', '<', '>', '<=', 'last_days'].includes(f.op) && (cols.has(f.binding) || f.concept === q.about)) &&
            !(f.value !== undefined && dateWords.has(String(f.value).toLowerCase())),
        ),
        ...o.set.filters,
      ];
    }
  }
  return m;
}
