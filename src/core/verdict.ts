// The verdict: deterministic rules over a confirmed mapping and the link evidence (spec §5.3, §13).
import { CLASS_RANK, directedClass, measureLink, nameTokens, sideLabel, THRESHOLDS, whereTheyFall, type DirectedClass, type Link, type Thresholds } from './links.js';
import { bindingColumn, bindingTable, requiredTables, type Filter, type Mapping } from './mapping.js';
import { keyColumn, nearestColumns, type HintContext } from './hints.js';
import { qi, ql, type QueryRunner } from './runner.js';

export type Outcome = 'answerable' | 'answerable_unverified' | 'partly' | 'needs_entity_matching' | 'not_answerable';

/** Most severe first. The verdict is the most severe outcome any rule reached. */
export const SEVERITY: Outcome[] = ['not_answerable', 'needs_entity_matching', 'partly', 'answerable_unverified', 'answerable'];

export type ReasonCode =
  | 'NO_PATH'
  | 'MEASURE_ABSENT'
  | 'LINK_BROKEN'
  | 'FILTER_BREAKS_LINK'
  | 'ENTITY_MATCH'
  | 'CONCEPT_ABSENT'
  | 'CONCEPT_DERIVABLE'
  | 'GRAIN_UNAVAILABLE'
  | 'WEAK_LINK'
  | 'NEEDS_NORMALISATION'
  | 'FANOUT'
  | 'MANY_TO_MANY'
  | 'UNVERIFIED'
  | 'NO_DATA'
  | 'PATH_OK'
  | 'DROPS_ROWS'
  | 'NATURAL_KEY'
  | 'NULL_KEYS'
  | 'LONG_PATH'
  | 'AMBIGUOUS_JOIN'
  | 'SEGMENT_DROPS'
  | 'NO_SUCH_VALUE';

export interface Reason {
  code: ReasonCode;
  outcome: Outcome | 'info';
  link?: string;
  detail: string;
  /** what would fix it, when the data says something specific */
  fix?: string;
}

export interface Hop {
  link: string;
  from: string;
  to: string;
  cls: DirectedClass['cls'];
  matched?: number;
  filtered?: boolean;
}

export interface Verdict {
  outcome: Outcome;
  reasons: Reason[];
  path: Hop[];
}

const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(x >= 0.995 && x < 1 ? 1 : x === 1 ? 0 : 1)}%`;

const COST: Partial<Record<DirectedClass['cls'], number>> = { key: 1, declared: 2, weak: 5, many_to_many: 8, broken: 12, entity_match: 20 };

interface Edge {
  link: Link;
  from: string;
  to: string;
  dc: DirectedClass;
}

function edges(links: Link[]): Edge[] {
  const out: Edge[] = [];
  for (const l of links) {
    if (COST[l.class_from_a.cls] !== undefined) out.push({ link: l, from: l.a.table, to: l.b.table, dc: l.class_from_a });
    if (COST[l.class_from_b.cls] !== undefined) out.push({ link: l, from: l.b.table, to: l.a.table, dc: l.class_from_b });
  }
  return out;
}

type Cost = [number, number, string];
const less = (x: Cost, y: Cost) => x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]);

/** Cheapest path from root to every table: fewest entity-match hops, then cost, then names (deterministic). */
// `want`: tables the question needs anyway. On an otherwise equal path, going through one of them
// beats a detour through a table the question never mentions.
function shortestPaths(root: string, es: Edge[], want: Set<string> = new Set()): Map<string, { cost: Cost; via: Edge[] }> {
  const best = new Map<string, { cost: Cost; via: Edge[] }>([[root, { cost: [0, 0, root], via: [] }]]);
  const done = new Set<string>();
  for (;;) {
    let cur: string | undefined;
    for (const [t, v] of best) if (!done.has(t) && (!cur || less(v.cost, best.get(cur)!.cost) < 0)) cur = t;
    if (!cur) break;
    done.add(cur);
    const here = best.get(cur)!;
    for (const e of es.filter((x) => x.from === cur).sort((a, b) => a.link.id.localeCompare(b.link.id))) {
      const c: Cost = [here.cost[0] + (e.dc.cls === 'entity_match' ? 1 : 0), here.cost[1] + COST[e.dc.cls]! + (want.has(e.to) ? 0 : 0.001), `${here.cost[2]}>${e.to}`];
      const prev = best.get(e.to);
      if (!prev || less(c, prev.cost) < 0) best.set(e.to, { cost: c, via: [...here.via, e] });
    }
  }
  return best;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

/** SQL for one filter on its own table, or undefined if it can't be applied. */
export function filterCondition(f: Filter): string | undefined {
  const col = bindingColumn(f.binding);
  if (f.status !== 'bound' || !f.applied || !f.op || f.value === undefined || f.value === '' || !col) return undefined;
  const text = `trim(CAST(${qi(col)} AS VARCHAR))`;
  // ISO, 2021/1/1 and US 3/14/2023 all read as dates
  const date = `COALESCE(TRY_CAST(${text} AS DATE), TRY_CAST(try_strptime(${text}, '%m/%d/%Y') AS DATE))`;
  const num = `TRY_CAST(${text} AS DOUBLE)`;
  if (f.op === '=') return `${text} = ${ql(f.value)}`;
  if (f.op === '!=') return `${text} <> ${ql(f.value)}`;
  if (f.op === 'last_days') {
    const n = Number(f.value);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    // Counted back from the newest date in the column, not from today, so results don't drift.
    const table = qi(bindingTable(f.binding)!);
    return `${date} > (SELECT max(${date}) FROM ${table}) - INTERVAL ${Math.round(n)} DAY`;
  }
  if (DATE_RE.test(f.value)) return `${date} ${f.op} TRY_CAST(${ql(f.value)} AS DATE)`;
  if (Number.isFinite(Number(f.value))) return `${num} ${f.op} ${Number(f.value)}`;
  return `${text} ${f.op} ${ql(f.value)}`;
}

function filterSql(m: Mapping, table: string): string | undefined {
  const parts = m.filters.filter((f) => bindingTable(f.binding) === table).map(filterCondition).filter((x): x is string => !!x);
  return parts.length ? parts.join(' AND ') : undefined;
}

export async function computeVerdict(
  m: Mapping,
  links: Link[],
  mode: 'data' | 'ddl' | 'both',
  db?: QueryRunner,
  t: Thresholds = THRESHOLDS,
  ctx?: HintContext,
): Promise<Verdict> {
  const reasons: Reason[] = [];
  const add = (r: Reason) => reasons.push(r);
  // Where the rows that fall out bunch up: one state, one segment. Said once per question, first among the notes.
  let segmentSaid = false;
  const segment = async (e: { link: Link; from: string; to: string }) => {
    if (segmentSaid || !db || !ctx || !e.link.data) return;
    const fromSide = e.link.a.table === e.from ? e.link.a : e.link.b;
    const toSide = e.link.a.table === e.from ? e.link.b : e.link.a;
    const cands = (ctx.profiles.get(e.from)?.columns ?? [])
      .filter((c) => c.distinct >= 2 && c.distinct <= 200 && c.uniq < 0.5 && !fromSide.columns.includes(c.column) && !['empty', 'date', 'decimal'].includes(c.format))
      .slice(0, 12)
      .map((c) => c.column);
    if (!cands.length) return;
    const mt = bindingTable(m.measure.status === 'bound' ? m.measure.binding : undefined);
    const mc = m.measure.kind === 'sum' && mt === e.from ? bindingColumn(m.measure.binding) : undefined;
    const f = await whereTheyFall(db, fromSide, toSide, cands, mc);
    if (!f) return;
    segmentSaid = true;
    const n = (x: number) => Math.round(x).toLocaleString('en-US');
    const lead = f.dropped === f.allDropped ? `Every row that falls out is ${f.column} = ${f.value}` : `${n(f.dropped)} of the ${n(f.allDropped)} rows that fall out are ${f.column} = ${f.value}`;
    const cover = f.dropped === f.total ? `That's all ${n(f.total)} of its rows, so for ${f.value} you'd get nothing.` : `That's ${n(f.dropped)} of its ${n(f.total)} rows (${pct(f.dropped / f.total)}).`;
    const carry = f.lost !== undefined && f.whole ? ` Together they carry ${n(f.lost)} of the ${n(f.whole)} total ${mc} (${pct(f.lost / f.whole)}).` : '';
    reasons.unshift({ code: 'SEGMENT_DROPS', outcome: 'info', link: e.link.id, detail: `${lead}. ${cover}${carry}` });
  };
  // For a concept nothing is bound to: the closest columns, or a plain "this needs a new source".
  const near = (concept: string): string | undefined => {
    if (!ctx) return undefined;
    const n = nearestColumns(concept, ctx);
    return n.length
      ? `Closest columns here: ${n.join(', ')}. If one of them is what you mean, pick it in the reading.`
      : `Nothing here comes close, so this needs a source that records ${concept}.`;
  };

  // Concepts
  if (m.measure.status === 'absent') {
    add({ code: 'MEASURE_ABSENT', outcome: 'not_answerable', detail: `Nothing in these tables holds "${m.measure.concept}", and it's the thing the question counts.`, fix: near(m.measure.concept) });
  } else if (m.measure.status === 'derivable') {
    add({ code: 'CONCEPT_DERIVABLE', outcome: 'partly', detail: `"${m.measure.concept}" isn't stored, but could be worked out${m.measure.from ? ` from ${m.measure.from}` : ''}.` });
  }
  for (const c of [...m.entities, ...m.filters]) {
    if (c.status === 'absent') add({ code: 'CONCEPT_ABSENT', outcome: 'partly', detail: `Nothing in these tables holds "${c.concept}".`, fix: near(c.concept) });
    if (c.status === 'derivable') add({ code: 'CONCEPT_DERIVABLE', outcome: 'partly', detail: `"${c.concept}" isn't stored, but could be worked out${c.from ? ` from ${c.from}` : ''}. You'd need that first.` });
  }
  for (const g of m.grain) {
    if (g.status === 'absent') add({ code: 'GRAIN_UNAVAILABLE', outcome: 'partly', detail: `You asked for it by ${g.concept}, and nothing here is broken out by ${g.concept}.`, fix: near(g.concept) });
    if (g.status === 'derivable') add({ code: 'CONCEPT_DERIVABLE', outcome: 'partly', detail: `Nothing is broken out by ${g.concept} yet, but it could be worked out${g.from ? ` from ${g.from}` : ''}.` });
  }

  // Path
  const required = requiredTables(m);
  const root = bindingTable(m.measure.status === 'bound' ? m.measure.binding : undefined) ?? required[0];
  const path: Hop[] = [];
  // Two tables that connect more than one way (pickup zone and dropoff zone): if the reading names one of
  // the columns, use that link and drop the others; if it doesn't, the question is ambiguous.
  // Only a column added under Involves picks a route: the measure or breakdown happening to be a key column
  // (counting committees.CMTE_ID) says what to count, not how to join.
  const named = new Set(m.entities.map((c) => (c.status === 'bound' ? c.binding?.toLowerCase() : undefined)).filter(Boolean) as string[]);
  const usable = (l: Link) => ['key', 'declared', 'weak'].includes(l.class_from_a.cls) || ['key', 'declared', 'weak'].includes(l.class_from_b.cls);
  const pairOf = (l: Link) => [l.a.table, l.b.table].sort().join('\u0000');
  const sideNamed = (l: Link) => [l.a, l.b].some((sd) => sd.columns.some((c) => named.has(`${sd.table}.${c}`.toLowerCase())));
  const groups = new Map<string, Link[]>();
  for (const l of links.filter(usable)) groups.set(pairOf(l), [...(groups.get(pairOf(l)) ?? []), l]);
  // An ID link beats matching on attributes (an address, a postcode): those only compete with each other.
  for (const [k, g] of groups) if (g.some((l) => !l.attribute)) groups.set(k, g.filter((l) => !l.attribute));
  // The reading's own words can pick too: "dropoff borough" means DOLocationID, "billing country" billing_country.
  const ROUTE_WORDS: Record<string, string> = { pu: 'pickup', do: 'dropoff', orig: 'origin', dest: 'destination', src: 'source', dst: 'destination', bill: 'billing', ship: 'shipping' };
  const conceptWords = new Set(
    [m.measure, ...m.entities, ...m.filters, ...m.grain].flatMap((c) => c.concept.toLowerCase().split(/[^a-z0-9]+/)).flatMap((w) => [w, w.replace(/s$/, '')]).filter((w) => w.length >= 3),
  );
  const routeTokens = (l: Link) => [l.a, l.b].flatMap((sd) => sd.columns.flatMap((c) => nameTokens(c))).map((t) => ROUTE_WORDS[t] ?? t);
  const dropped = new Set<string>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const common = g.map(routeTokens).reduce((acc, ts) => acc.filter((t) => ts.includes(t)));
    const wordsPick = g.filter((l) => routeTokens(l).some((t) => !common.includes(t) && conceptWords.has(t)));
    const chosen = g.filter(sideNamed).length ? g.filter(sideNamed) : wordsPick;
    if (chosen.length) for (const l of g) if (!chosen.includes(l)) dropped.add(l.id);
  }
  const pathLinks = links.filter((l) => !dropped.has(l.id));
  if (root) {
    const best = shortestPaths(root, edges(pathLinks), new Set(required));
    const used = new Map<string, { e: Edge; depth: number }>();
    for (const target of required) {
      if (target === root) continue;
      const p = best.get(target);
      if (!p) {
        const rk = ctx && keyColumn(root, ctx);
        const tk = ctx && keyColumn(target, ctx);
        const fix = rk
          ? `To connect them, ${target} needs a column holding ${root}'s key (${root}.${rk})${tk ? `, or ${root} needs one holding ${target}.${tk}` : ''}.`
          : tk
            ? `To connect them, ${root} needs a column holding ${target}'s key (${target}.${tk}).`
            : undefined;
        // Same column name on both sides, different values: the classic trap, so name it.
        const ends = (l: Link) => [l.a.table, l.b.table];
        const clash =
          links.find((l) => l.class === 'name_collision' && ends(l).includes(root) && ends(l).includes(target)) ??
          links.find((l) => l.class === 'name_collision' && (ends(l).includes(root) || ends(l).includes(target)));
        const clashNote = clash
          ? (() => {
              const mine = ends(clash).includes(root) ? root : target;
              const [here, there] = clash.a.table === mine ? [clash.a, clash.b] : [clash.b, clash.a];
              const d = clash.data;
              const n = d ? (clash.a.table === mine ? d.matched_rows_a_n : d.matched_rows_b_n) : undefined;
              const rows = d ? (clash.a.table === mine ? d.rows_a : d.rows_b) : undefined;
              return ` ${sideLabel(here)} looks like it should point at ${sideLabel(there)}${n !== undefined && rows !== undefined ? `, but ${n.toLocaleString('en-US')} of ${rows.toLocaleString('en-US')} rows match` : ''}: same name, different IDs.`;
            })()
          : ' No shared key, and no attribute to match on.';
        add({ code: 'NO_PATH', outcome: 'not_answerable', detail: `Nothing connects ${root} to ${target}.${clashNote}`, fix });
        continue;
      }
      p.via.forEach((e, depth) => used.set(`${e.link.id}:${e.from}`, { e, depth }));
    }
    // A filter value no row has ("Conneticut") is its own problem, not the join's.
    const emptyTables = new Set<string>();
    if (db) {
      for (const f of m.filters) {
        const cond = filterCondition(f);
        const table = bindingTable(f.binding);
        const col = bindingColumn(f.binding);
        if (!cond || !table || !col) continue;
        try {
          const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${qi(table)} WHERE ${cond}`);
          if (Number(n) > 0) continue;
        } catch {
          continue;
        }
        emptyTables.add(table);
        let near: string[] = [];
        if (f.op === '=' && f.value) {
          const v = `trim(CAST(${qi(col)} AS VARCHAR))`;
          const rows = await db.all(
            `SELECT DISTINCT ${v} AS v, levenshtein(lower(${v}), lower(${ql(f.value)})) AS d FROM ${qi(table)} WHERE ${v} IS NOT NULL AND ${v} <> '' ORDER BY 2, 1 LIMIT 3`,
          );
          near = rows.filter((r) => Number(r.d) <= Math.max(2, Math.ceil(f.value!.length / 3))).map((r) => String(r.v));
        }
        add({
          code: 'NO_SUCH_VALUE',
          outcome: 'not_answerable',
          detail: `No row in ${table} has ${col} ${f.op ?? '='} ${f.value}, so this filter leaves nothing to count.`,
          ...(near.length ? { fix: `Closest values in ${col}: ${near.join(', ')}.` } : {}),
        });
      }
    }
    // Walk outwards from the measure's table: nearest hops first, then by link id.
    const hops = [...used.values()].sort((a, b) => a.depth - b.depth || a.e.link.id.localeCompare(b.e.link.id) || a.e.from.localeCompare(b.e.from)).map((x) => x.e);
    for (const e of hops) {
      let dc = e.dc;
      let filtered = false;
      const where = filterSql(m, e.from);
      if (where && db && e.link.data && !emptyTables.has(e.from)) {
        const fromA = e.link.a.table === e.from;
        const drive = fromA ? e.link.a : e.link.b;
        const target = fromA ? e.link.b : e.link.a;
        const ev = await measureLink(db, drive, target, { a: fromA ? e.link.label_a : e.link.label_b }, where);
        // Uniqueness belongs to the whole target table, so it comes from the unfiltered evidence.
        ev.uniq_a = fromA ? e.link.data.uniq_a : e.link.data.uniq_b;
        ev.uniq_b = fromA ? e.link.data.uniq_b : e.link.data.uniq_a;
        ev.containment_a_in_b = Math.max(e.link.data.containment_a_in_b, e.link.data.containment_b_in_a);
        dc = directedClass('a', { declared: false, nameMatch: false }, e.link.attribute, ev, undefined, t);
        filtered = true;
        const drivingRows = ev.rows_a - ev.null_rows_a;
        const matchedN = ev.matched_rows_a_n;
        // The filter breaks the link only if it makes things worse than they already were. A link
        // that is weak or attribute-only with or without the filter gets its usual reason below.
        if ((CLASS_RANK[dc.cls] > CLASS_RANK['weak'] || dc.cls === 'none') && CLASS_RANK[dc.cls] > CLASS_RANK[e.dc.cls]) {
          add({
            code: 'FILTER_BREAKS_LINK',
            outcome: 'not_answerable',
            link: e.link.id,
            detail: `With your filter, ${matchedN} of ${drivingRows} ${e.from} rows find a match in ${e.to} (${pct(dc.matched ?? 0)}), against ${pct(e.dc.matched ?? 0)} overall. Unmatched: ${ev.unmatched_examples_a.slice(0, 4).join('; ')}.`,
          });
          path.push({ link: e.link.id, from: e.from, to: e.to, cls: dc.cls, matched: dc.matched, filtered });
          continue;
        }
      }
      // A filter on the far table counts too: if the rows it keeps find nothing to join back to, the
      // question comes back empty even though the link is fine overall.
      const whereTo = filterSql(m, e.to);
      if (whereTo && db && e.link.data && !emptyTables.has(e.to) && !filtered) {
        const fromA = e.link.a.table === e.from;
        const far = fromA ? e.link.b : e.link.a;
        const near = fromA ? e.link.a : e.link.b;
        const back = await measureLink(db, far, near, {}, whereTo);
        const overall = fromA ? e.link.class_from_b : e.link.class_from_a;
        if (back.matched_rows_a_n === 0 && (back.rows_a - back.null_rows_a) > 0 && (overall.matched ?? 0) > 0) {
          add({
            code: 'FILTER_BREAKS_LINK',
            outcome: 'not_answerable',
            link: e.link.id,
            detail: `Your filter keeps ${(back.rows_a - back.null_rows_a).toLocaleString('en-US')} ${e.to} rows, and none of them find a match in ${e.from} (against ${pct(overall.matched ?? 0)} overall). Unmatched: ${back.unmatched_examples_a.slice(0, 4).join('; ')}.`,
          });
          path.push({ link: e.link.id, from: e.from, to: e.to, cls: 'none', matched: 0, filtered: true });
          continue;
        }
      }
      path.push({ link: e.link.id, from: e.from, to: e.to, cls: dc.cls, matched: dc.matched, filtered });
      const label = `${e.from} → ${e.to} (${sideLabel(e.link.a)} = ${sideLabel(e.link.b)})`;
      const ev = e.link.data;
      const fromA = e.link.a.table === e.from;
      const matchedN = ev ? (fromA ? ev.matched_rows_a_n : ev.matched_rows_b_n) : 0;
      const nullsN = ev ? (fromA ? ev.null_rows_a : ev.null_rows_b) : 0;
      const rowsN = ev ? (fromA ? ev.rows_a : ev.rows_b) - nullsN : 0;
      const examples = ev ? (fromA ? ev.unmatched_examples_a : ev.unmatched_examples_b) : [];
      // When matching only works after cleanup (case, spaces, leading zeros), say both numbers: the raw
      // count beside the cleaned-up rate read as wrong arithmetic (2,060 of 6,000 is not 41.9%).
      const normRate = ev && ev.needs_normalisation ? (fromA ? ev.normalised_matched_rows_a : ev.normalised_matched_rows_b) : undefined;
      const cleaned = ev?.needs_normalisation === 'strip_leading_zeros' ? 'leading zeros are' : 'case and stray spaces are';
      const rate =
        dc.matched === undefined
          ? ''
          : normRate !== undefined && rowsN
            ? `${matchedN.toLocaleString('en-US')} of ${rowsN.toLocaleString('en-US')} ${e.from} rows with a key match as stored (${pct(matchedN / rowsN)}), and ${Math.round(normRate * rowsN).toLocaleString('en-US')} (${pct(normRate)}) once ${cleaned} ignored`
            : `${matchedN.toLocaleString('en-US')} of ${rowsN.toLocaleString('en-US')} ${e.from} rows with a key (${pct(dc.matched)})`;
      if (ev && nullsN > 0 && !filtered) {
        const col = (fromA ? e.link.a : e.link.b).columns.join(' + ');
        add({
          code: 'NULL_KEYS',
          outcome: 'info',
          link: e.link.id,
          detail: `${nullsN.toLocaleString('en-US')} of ${(rowsN + nullsN).toLocaleString('en-US')} ${e.from} rows have no ${col} at all, so they can't be tied to ${e.to}. That's fine if they're outside the question. If they belong in it, the answer comes up short.`,
        });
      }
      switch (dc.cls) {
        case 'key':
          if (dc.natural_key) add({ code: 'NATURAL_KEY', outcome: 'info', link: e.link.id, detail: `${label} joins on an attribute, not an ID, but here it behaves like a key: ${rate} match.` });
          if (ev && !filtered && matchedN < rowsN) {
            await segment(e);
            add({ code: 'DROPS_ROWS', outcome: 'info', link: e.link.id, detail: `${label}: ${rate} find a match. ${(rowsN - matchedN).toLocaleString('en-US')} don't: ${examples.slice(0, 9).join('; ')}.` });
          }
          break;
        case 'declared':
          add({ code: 'UNVERIFIED', outcome: 'answerable_unverified', link: e.link.id, detail: `${label} ${e.link.ddl?.declared_fk ? 'is declared in the definitions' : 'matches by name in the definitions, with a key on one side'}. Without data there's no way to check how many rows actually match.` });
          break;
        case 'weak':
          if (!filtered) await segment(e);
          add({ code: 'WEAK_LINK', outcome: 'partly', link: e.link.id, detail: `${label}: only ${rate} find a match. The rest fall out of any answer. Examples: ${examples.slice(0, 4).join('; ')}.` });
          break;
        case 'many_to_many':
          add({ code: 'MANY_TO_MANY', outcome: 'partly', link: e.link.id, detail: `${label}: neither side is unique, so rows can match many-to-many. Going through the table that owns this key is usually the fix.` });
          break;
        case 'broken':
          if (!filtered) await segment(e);
          add({ code: 'LINK_BROKEN', outcome: 'not_answerable', link: e.link.id, detail: `${label} looks like a key, but only ${rate} find a match. Examples that don't: ${examples.slice(0, 4).join('; ')}.` });
          break;
        case 'entity_match':
          add({
            code: 'ENTITY_MATCH',
            outcome: 'needs_entity_matching',
            link: e.link.id,
            detail: `${label}: the only way across is matching on ${(fromA ? e.link.a : e.link.b).columns.join(' + ')}, which isn't an ID.${rate ? ` ${normRate !== undefined ? rate.charAt(0).toUpperCase() + rate.slice(1) : `${rate} match today`}.` : ''} Someone has to decide when two records are the same thing.`,
          });
          break;
      }
      if (dc.fanout && ['count', 'sum', 'avg'].includes(m.measure.kind)) {
        add({ code: 'FANOUT', outcome: 'partly', link: e.link.id, detail: `${label}: one ${e.from} row matches many ${e.to} rows, so a ${m.measure.kind} would count some rows more than once. Roll ${e.to} up first.` });
      }
      if (ev?.needs_normalisation && !filtered) {
        const what = ev.needs_normalisation === 'lower_trim' ? 'differences in case and stray spaces' : 'missing leading zeros';
        add({ code: 'NEEDS_NORMALISATION', outcome: 'partly', link: e.link.id, detail: `${label}: some rows only match once ${what} are ignored. Fix that in the join, or the count comes up short.` });
      }
    }
  }

  for (const h of path) {
    const l = links.find((x) => x.id === h.link);
    if (!l || dropped.has(l.id)) continue;
    const others = (groups.get(pairOf(l)) ?? []).filter((x) => x.id !== l.id && !dropped.has(x.id));
    if (!others.length) continue;
    // With data, how many rows each route ties together: two routes, two numbers.
    const routes = [l, ...others].map((x) => {
      const fromA = x.a.table === h.from;
      const n = x.data ? (fromA ? x.data.matched_rows_a_n : x.data.matched_rows_b_n) : undefined;
      return `${sideLabel(x.a)} = ${sideLabel(x.b)}${n !== undefined ? ` (${n.toLocaleString('en-US')} ${h.from} rows match)` : ''}`;
    });
    reasons.push({
      code: 'AMBIGUOUS_JOIN',
      outcome: 'partly',
      link: l.id,
      detail: `${h.from} and ${h.to} connect ${others.length === 1 ? 'two' : others.length + 1} ways: ${routes.join('; ')}. They can give different answers, and the reading doesn't say which one you mean.`,
      fix: `Add the column you mean under Involves (for example ${sideLabel(others[0].a.table === h.from ? others[0].a : others[0].b)}), and the check uses that join.`,
    });
  }
  let outcome: Outcome = 'answerable';
  for (const r of reasons) {
    if (r.outcome === 'info') continue;
    if (SEVERITY.indexOf(r.outcome) < SEVERITY.indexOf(outcome)) outcome = r.outcome;
  }
  // A caution, not a verdict change: each extra hop is another place to lose or double rows.
  if (path.length >= 3) {
    reasons.push({
      code: 'LONG_PATH',
      outcome: 'info',
      detail: `This crosses ${path.length} links to get there. Each one is another place for rows to drop out or get counted twice, so it's worth opening the evidence on every hop.`,
    });
  }
  // DDL alone can never verify a "yes" (V2).
  if (mode === 'ddl' && outcome === 'answerable') {
    outcome = 'answerable_unverified';
    reasons.push({ code: 'NO_DATA', outcome: 'answerable_unverified', detail: 'This only used table definitions. Load data to see real match rates.' });
  }
  if (outcome === 'answerable') reasons.unshift({ code: 'PATH_OK', outcome: 'answerable', detail: path.length ? 'Every link on the path is a key that holds up in the data.' : 'Everything this question needs is in one table.' });
  return { outcome, reasons, path };
}
