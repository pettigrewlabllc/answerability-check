// Picks the EHRSQL held-out questions (seeded, so rerunning gives the same 40).
// Impossible ones: only templates that are impossible because a table or column is missing.
// Advice, schedules, other departments and drug-class questions fail for reasons that have
// nothing to do with the schema, so they are left out. Possible ones: a matched sample spread
// across the tables their gold SQL touches.
//
//   npx tsx scripts/ehrsql-select.ts <path to EHRSQL dataset/ehrsql/mimic_iii/valid.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MISSING_SCHEMA: Record<string, number> = {
  'patient address': 4,
  'travel history': 3,
  'procedure duration': 3,
  "patient's contact information": 3,
  'family history': 2,
  'single room information': 2,
  'test results': 2,
  'icd code': 1,
};
const POSSIBLE = 20;

let seed = 20261114;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const shuffle = <T>(a: T[]) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};

interface Q { id: string; question: string; template: string; query: string; is_impossible?: boolean }
const all: Q[] = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const picked: { id: string; question: string; group: string }[] = [];
for (const [t, n] of Object.entries(MISSING_SCHEMA)) {
  for (const q of shuffle(all.filter((x) => x.is_impossible && x.template === t)).slice(0, n)) picked.push({ id: q.id, question: q.question, group: `impossible: ${t}` });
}
// Possible: one per distinct set of tables in the gold query, round-robin, so joins and single tables both appear.
const tablesOf = (sql: string) => [...new Set([...sql.toLowerCase().matchAll(/\b(?:from|join)\s+([a-z_]+)/g)].map((m) => m[1]))].sort().join('+');
const byShape = new Map<string, Q[]>();
for (const q of shuffle(all.filter((x) => !x.is_impossible && x.query !== 'null'))) {
  const k = tablesOf(q.query);
  byShape.set(k, [...(byShape.get(k) ?? []), q]);
}
const shapes = shuffle([...byShape.keys()].sort());
for (let round = 0; picked.filter((p) => p.group.startsWith('possible')).length < POSSIBLE; round++) {
  for (const k of shapes) {
    const q = byShape.get(k)![round];
    if (q && picked.filter((p) => p.group.startsWith('possible')).length < POSSIBLE) picked.push({ id: q.id, question: q.question, group: `possible: ${k}` });
  }
}
writeFileSync(join(import.meta.dirname, '..', 'fixtures', 'ehrsql', 'selected.json'), JSON.stringify(picked, null, 2) + '\n');
console.log(picked.map((p, i) => `${String(i + 1).padStart(2)} ${p.group.padEnd(48)} ${p.question}`).join('\n'));
