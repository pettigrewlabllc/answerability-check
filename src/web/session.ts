// Loading tables into the browser's DuckDB and running the shared core over them.
import { linksFor, verdictsFor } from '../core/analyse';
import type { Link } from '../core/links';
import { draftMapping, type Question } from '../core/mapping';
import { draftWithModel } from '../core/model-draft';
import { clarifyQuestions, type ClarifyQuestion } from '../core/clarify';
import { checkRelationships, isSemanticYaml, readSemanticModels, semanticAsDdl, type RelationshipCheck, type SemanticRead } from '../core/semantic';
import { copy } from './copy';
import { questionsFromYaml, type AnalysedQuestion } from '../core/report';
import { loadFile, loadWorkbook, type LoadResult } from '../core/load';
import { fileKind, tableNameFromFile } from '../core/runner';
import { buildWorkspace, type Workspace } from '../core/workspace';
import { getEngine } from './engine';

export interface Loaded {
  /** what happened to each file: notes on how it was read, or why it was skipped */
  files: LoadResult[];
  /** questions and readings from a questions.yml dropped in with the data */
  saved?: Question[];
  /** joins declared in dbt semantic models, each checked against the data */
  declared?: RelationshipCheck[];
  semantic?: SemanticRead;
  ws: Workspace;
  links: Link[];
  tables: string[];
  ddl?: string;
  label: string;
}

export type SampleId = 'counties' | 'fec' | 'devices' | 'devices-ddl';

const SAMPLES: Record<SampleId, { dir: string; files: string[]; ddl?: boolean; label: string }> = {
  counties: { dir: 'us-counties', files: ['county_population_2023.csv', 'county_gazetteer_2020.csv', 'state_population_2023.csv'], label: 'US counties' },
  fec: {
    dir: 'fec-2024',
    files: ['candidate_summary.csv', 'candidates.csv', 'committees.csv', 'candidate_committee_linkage.csv'],
    label: 'FEC 2024',
  },
  devices: {
    dir: 'device-fleet',
    files: ['device_telemetry.csv', 'crm_contacts.csv', 'crm_accounts.csv', 'crm_organizations.csv', 'consumer_users.csv', 'support_tickets.csv'],
    label: 'Device fleet',
  },
  'devices-ddl': { dir: 'device-fleet', files: [], ddl: true, label: 'Device fleet, definitions only' },
};

let loadedNames: string[] = [];

// One load at a time: two at once (a double tap, or React running an effect twice in dev) would
// drop each other's tables halfway through.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

async function reset() {
  const db = await getEngine();
  for (const t of loadedNames) await db.run(`DROP TABLE IF EXISTS "${t.replace(/"/g, '""')}"`);
  loadedNames = [];
}

export type Progress = (file: string, i: number, n: number) => void;

async function finish(tables: string[], ddl: string | undefined, label: string, files: LoadResult[]): Promise<Loaded> {
  const db = await getEngine();
  const ws = await buildWorkspace(tables.length ? db : undefined, tables, ddl);
  const links = await linksFor(ws, db);
  return { ws, links, tables, ddl, label, files };
}

export function loadSample(id: SampleId, progress?: Progress): Promise<{ loaded: Loaded; questions: Question[] }> {
  return oneAtATime(() => loadSampleNow(id, progress));
}

async function loadSampleNow(id: SampleId, progress?: Progress): Promise<{ loaded: Loaded; questions: Question[] }> {
  await reset();
  const s = SAMPLES[id];
  const db = await getEngine();
  const base = import.meta.env.BASE_URL;
  const results: LoadResult[] = [];
  for (const [i, f] of s.files.entries()) {
    progress?.(f, i + 1, s.files.length);
    const buf = new Uint8Array(await (await fetch(`${base}${s.dir}/${f}`)).arrayBuffer());
    const size = await db.registerFile(f, buf);
    const r = await loadFile(db, tableNameFromFile(f), f, 'csv', size);
    results.push(r);
    if (r.ok) loadedNames.push(r.table);
  }
  const ddl = s.ddl ? await (await fetch(`${base}${s.dir}/schema.sql`)).text() : undefined;
  const questions = questionsFromYaml(await (await fetch(`${base}${s.dir}/questions.yml`)).text());
  return { loaded: await finish([...loadedNames], ddl, s.label, results), questions };
}

export function loadUserInput(files: File[], ddl: string, progress?: Progress): Promise<Loaded> {
  return oneAtATime(() => loadUserInputNow(files, ddl, progress));
}

async function loadUserInputNow(files: File[], ddl: string, progress?: Progress): Promise<Loaded> {
  await reset();
  const db = await getEngine();
  const results: LoadResult[] = [];
  const used = new Set<string>();
  let saved: Question[] | undefined;
  const semantic: SemanticRead = { models: [], relationships: [], refused: [], problems: [] };
  for (const [i, f] of files.entries()) {
    if (/\.ya?ml$/i.test(f.name)) {
      const text = await f.text();
      // A dbt semantic model file declares joins; anything else is a saved questions.yml.
      if (isSemanticYaml(text)) {
        const r = readSemanticModels(text);
        for (const k of ['models', 'relationships', 'refused', 'problems'] as const) (semantic[k] as unknown[]).push(...r[k]);
      } else saved = [...(saved ?? []), ...questionsFromYaml(text)];
      continue;
    }
    progress?.(f.name, i + 1, files.length);
    if (/\.(xlsx|xlsm|xls|ods)$/i.test(f.name)) {
      const rs = await loadWorkbook(db, f.name, new Uint8Array(await f.arrayBuffer()), async (name, data) => {
        await db.registerFile(name, data);
        return name;
      }, used);
      results.push(...rs);
      for (const r of rs) if (r.ok) loadedNames.push(r.table);
      continue;
    }
    const kind = fileKind(f.name);
    // two files with the same base name (orders.csv, orders.json) get distinct tables
    let t = tableNameFromFile(f.name);
    for (let k = 2; used.has(t); k++) t = `${tableNameFromFile(f.name)}_${k}`;
    if (kind) await db.registerHandle(f.name, f);
    let r = await loadFile(db, t, f.name, kind, f.size);
    // The browser build of DuckDB can't read latin-1 itself; if a CSV isn't UTF-8, transcode it here.
    if (kind === 'csv' && (!r.ok || r.warnings.some((w) => /skipped|latin-1/.test(w))) && f.size > 0) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      let valid = true;
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        valid = false;
      }
      if (!valid) {
        const utf8 = new TextEncoder().encode(new TextDecoder('windows-1252').decode(bytes));
        const name = `${f.name}.utf8.csv`;
        const size = await db.registerFile(name, utf8);
        const again = await loadFile(db, t, name, 'csv', size);
        if (again.ok) {
          r = { ...again, file: f.name, warnings: ['Not valid UTF-8, so it was read as latin-1. Check accented letters look right.', ...again.warnings] };
        }
      }
    }
    results.push(r);
    if (r.ok) {
      used.add(t);
      loadedNames.push(t);
    }
  }
  const data = files.filter((f) => !/\.ya?ml$/i.test(f.name));
  const allDdl = [ddl.trim(), semantic.models.length ? semanticAsDdl(semantic) : ''].filter(Boolean).join('\n\n');
  const l = await finish([...loadedNames], allDdl || undefined, data.length ? `${data.length} file${data.length === 1 ? '' : 's'}` : 'definitions', results);
  const declared = semantic.relationships.length ? await checkRelationships(loadedNames.length ? db : undefined, semantic, [...loadedNames]) : undefined;
  return { ...l, ...(saved ? { saved } : {}), ...(semantic.models.length ? { semantic, declared } : {}) };
}

/** Draft readings for questions that have none: with Gemini when a key is given, else (or on failure) the rules. */
export async function draftAll(
  loaded: Loaded,
  questions: Question[],
  geminiKey?: string,
  notes?: (id: string, note: string) => void,
  /** multiple-choice questions for the parts of a rule draft it wasn't sure about */
  asks?: (id: string, qs: ClarifyQuestion[]) => void,
): Promise<Question[]> {
  const db = await getEngine();
  const data = loaded.tables.length ? db : undefined;
  const complete = geminiKey ? (await import('../engine/gemini')).geminiComplete(geminiKey) : undefined;
  const out: Question[] = [];
  for (const q of questions) {
    if (q.mapping) {
      out.push(q);
      continue;
    }
    if (complete) {
      try {
        const { mapping, dropped } = await draftWithModel(q.text, loaded.ws.schema, loaded.ws.profiles, complete, data);
        if (dropped.length) notes?.(q.id, copy.modelDropped(dropped.join(', ')));
        out.push({ ...q, mapping });
        continue;
      } catch (e) {
        notes?.(q.id, copy.modelFailed(e instanceof Error ? e.message.split('\n')[0].slice(0, 120) : String(e)));
      }
    }
    const mapping = await draftMapping(q.text, loaded.ws.schema, loaded.ws.profiles, data);
    if (asks) {
      const qs = await clarifyQuestions(q.text, loaded.ws.schema, loaded.ws.profiles, mapping, data);
      if (qs.length) asks(q.id, qs);
    }
    out.push({ ...q, mapping });
  }
  return out;
}

export async function runVerdicts(loaded: Loaded, questions: Question[]): Promise<AnalysedQuestion[]> {
  const db = await getEngine();
  return verdictsFor(loaded.ws, questions, loaded.links, db);
}
