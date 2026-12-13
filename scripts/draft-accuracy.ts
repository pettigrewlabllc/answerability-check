// How good is the rule-based draft? For every question with a confirmed reading (the fixture
// cases and the sample questions), draft a reading from the question text alone and compare it
// with the confirmed one, field by field. Writes fixtures/DRAFT-ACCURACY.md.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { draftMapping, type Concept, type Mapping } from '../src/core/mapping';
import { questionsFromYaml } from '../src/core/report';
import { fileKind, loadSql, tableNameFromFile } from '../src/core/runner';
import { buildWorkspace } from '../src/core/workspace';
import { nodeRunner } from '../src/engine/node';

const ROOT = join(import.meta.dirname, '..');

interface Item {
  id: string;
  question: string;
  dir: string;
  ddl?: string;
  confirmed: Mapping;
}

const items: Item[] = [];
for (const id of readdirSync(join(ROOT, 'fixtures', 'cases')).sort()) {
  const dir = join(ROOT, 'fixtures', 'cases', id);
  const meta = parse(readFileSync(join(dir, 'case.yml'), 'utf8'));
  items.push({
    id,
    question: meta.question,
    dir: meta.data_from ? resolve(dir, meta.data_from) : dir,
    ddl: existsSync(join(dir, 'schema.sql')) ? readFileSync(join(dir, 'schema.sql'), 'utf8') : undefined,
    confirmed: meta.mapping,
  });
}
for (const s of readdirSync(join(ROOT, 'samples')).sort()) {
  const f = join(ROOT, 'samples', s, 'questions.yml');
  if (!existsSync(f)) continue;
  for (const q of questionsFromYaml(readFileSync(f, 'utf8'))) {
    if (q.mapping) items.push({ id: `${s}/${q.id}`, question: q.text, dir: join(ROOT, 'samples', s), confirmed: q.mapping });
  }
}

/** Counting rows of one table is the same reading whether it names the table, its id, or any column with kind count. */
const COUNTS = new Set(['count', 'count_distinct']);
function sameMeasure(d: { status: string; binding?: string; kind: string }, c: { status: string; binding?: string; kind: string }): boolean {
  if ((d.status === 'bound' ? `bound:${d.binding}` : d.status) === (c.status === 'bound' ? `bound:${c.binding}` : c.status)) return true;
  if (d.status !== 'bound' || c.status !== 'bound' || !COUNTS.has(d.kind) || c.kind !== 'count') return false;
  const [dt, dc] = (d.binding ?? '').split('.');
  return dt === (c.binding ?? '').split('.')[0] && (!dc || /(^|_)id$|Id$|ID$/.test(dc));
}

const key = (c: Concept) => (c.status === 'bound' ? `bound:${c.binding}` : c.status);
const table = (b?: string) => b?.split('.')[0];

interface Score {
  id: string;
  question: string;
  measure: boolean;
  measureTable: boolean;
  kind: boolean;
  grain: boolean;
  filters: boolean;
  entities: boolean;
  notes: string[];
}

// One loaded workspace per folder: loading the same files once per question made a run take minutes.
const cache = new Map<string, { db: Awaited<ReturnType<typeof nodeRunner>>; names: string[]; ws: Awaited<ReturnType<typeof buildWorkspace>> }>();
async function workspaceFor(dir: string, ddl?: string) {
  const k = `${dir}\0${ddl ?? ''}`;
  if (!cache.has(k)) {
    const db = await nodeRunner();
    const names: string[] = [];
    for (const f of readdirSync(dir).sort()) {
      const kind = fileKind(f);
      if (!kind || f.endsWith('.sql')) continue;
      const t = tableNameFromFile(f);
      await db.run(loadSql(t, join(dir, f), kind));
      names.push(t);
    }
    cache.set(k, { db, names, ws: await buildWorkspace(names.length ? db : undefined, names, ddl) });
  }
  return cache.get(k)!;
}

const scores: Score[] = [];
for (const it of items) {
  const { db, names, ws } = await workspaceFor(it.dir, it.ddl);
  const d = await draftMapping(it.question, ws.schema, ws.profiles, names.length ? db : undefined);
  const c = it.confirmed;
  const notes: string[] = [];
  const measure = sameMeasure(d.measure, c.measure);
  const measureTable = c.measure.status !== 'bound' ? !measure ? d.measure.status === c.measure.status : true : table(d.measure.binding) === table(c.measure.binding);
  if (!measure) notes.push(`measure: drafted ${key(d.measure)}, confirmed ${key(c.measure)}`);
  const kind = measure || d.measure.kind === c.measure.kind;
  if (!kind) notes.push(`kind: drafted ${d.measure.kind}, confirmed ${c.measure.kind}`);
  const gd = d.grain.map(key).sort().join(',');
  const gc = c.grain.map((g) => (g.status === 'derivable' ? 'absent|derivable' : key(g))).sort().join(',');
  const grain = gd === gc || gc.split(',').every((x, i) => x === 'absent|derivable' ? ['absent', 'derivable'].includes(gd.split(',')[i]) : x === gd.split(',')[i]) && gd.split(',').length === gc.split(',').length;
  if (!grain) notes.push(`grain: drafted [${gd}], confirmed [${gc}]`);
  const vf = (m: Mapping) => m.filters.filter((f) => f.value !== undefined).map((f) => `${f.binding}=${f.value}`).sort().join(',');
  const filters = vf(d) === vf(c);
  if (!filters) notes.push(`value filters: drafted [${vf(d)}], confirmed [${vf(c)}]`);
  // Inputs the confirmed reading needs (land area for a density) have to be in the draft too. Extra ones are harmless.
  const ents = (m: Mapping) => new Set(m.entities.filter((e) => e.status === 'bound' && e.binding?.includes('.')).map((e) => e.binding!));
  const missing = [...ents(c)].filter((b) => !ents(d).has(b));
  const entities = missing.length === 0;
  if (!entities) notes.push(`inputs missing from the draft: ${missing.join(', ')}`);
  scores.push({ id: it.id, question: it.question, measure, measureTable, kind, grain, filters, entities, notes });
}

// The FEC sample is held out: the draft rules were never tuned on it.
const HELD = (s: Score) => s.id.startsWith('fec-2024/');
const tuned = scores.filter((s) => !HELD(s));
const held = scores.filter(HELD);
const n = tuned.length;
const count = (k: keyof Score, set = tuned) => set.filter((s) => s[k] === true).length;
const allRight = (set: Score[]) => set.filter((s) => s.measure && s.kind && s.grain && s.filters && s.entities).length;
const all = allRight(tuned);
const lines = [
  '# Draft accuracy',
  '',
  'Generated by `npx tsx scripts/draft-accuracy.ts`. For each question with a confirmed reading, the rule-based draft is made from the question text alone and compared with the confirmed reading.',
  '',
  '| Field | Right |',
  '|---|---|',
  `| What it counts (exact column) | ${count('measure')}/${n} |`,
  `| What it counts (right table) | ${count('measureTable')}/${n} |`,
  `| How it counts (sum, count distinct...) | ${count('kind')}/${n} |`,
  `| Broken out by | ${count('grain')}/${n} |`,
  `| Value filters | ${count('filters')}/${n} |`,
  `| Inputs it needs (land area for a density) | ${count('entities')}/${n} |`,
  `| Whole reading right, no edits needed | **${all}/${n}** |`,
  '',
  `**Held out** (real FEC files, never used to tune the draft): what it counts ${count('measure', held)}/${held.length}, how ${count('kind', held)}/${held.length}, broken out by ${count('grain', held)}/${held.length}, value filters ${count('filters', held)}/${held.length}, whole reading right **${allRight(held)}/${held.length}**.`,
  '',
  '## Misses',
  '',
  ...scores.filter((s) => s.notes.length).map((s) => `- **${s.id}** "${s.question}": ${s.notes.join('; ')}`),
  '',
];
writeFileSync(join(ROOT, 'fixtures', 'DRAFT-ACCURACY.md'), lines.join('\n'));
console.log(lines.slice(4, 14).join('\n'));
for (const s of scores) if (s.notes.length) console.log(`- ${s.id}: ${s.notes.join('; ')}`);
