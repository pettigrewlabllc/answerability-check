// Loading tables into the browser's DuckDB and running the shared core over them.
import { linksFor, verdictsFor } from '../core/analyse';
import type { Link } from '../core/links';
import { draftMapping, type Question } from '../core/mapping';
import { questionsFromYaml, type AnalysedQuestion } from '../core/report';
import { fileKind, loadSql, tableNameFromFile } from '../core/runner';
import { buildWorkspace, type Workspace } from '../core/workspace';
import { getEngine } from './engine';

export interface Loaded {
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

async function reset() {
  const db = await getEngine();
  for (const t of loadedNames) await db.run(`DROP TABLE IF EXISTS "${t.replace(/"/g, '""')}"`);
  loadedNames = [];
}

async function finish(tables: string[], ddl: string | undefined, label: string): Promise<Loaded> {
  const db = await getEngine();
  const ws = await buildWorkspace(tables.length ? db : undefined, tables, ddl);
  const links = await linksFor(ws, db);
  return { ws, links, tables, ddl, label };
}

export async function loadSample(id: SampleId): Promise<{ loaded: Loaded; questions: Question[] }> {
  await reset();
  const s = SAMPLES[id];
  const db = await getEngine();
  const base = import.meta.env.BASE_URL;
  for (const f of s.files) {
    const buf = new Uint8Array(await (await fetch(`${base}${s.dir}/${f}`)).arrayBuffer());
    await db.registerFile(f, buf);
    const t = tableNameFromFile(f);
    await db.run(loadSql(t, f, 'csv'));
    loadedNames.push(t);
  }
  const ddl = s.ddl ? await (await fetch(`${base}${s.dir}/schema.sql`)).text() : undefined;
  const questions = questionsFromYaml(await (await fetch(`${base}${s.dir}/questions.yml`)).text());
  return { loaded: await finish([...loadedNames], ddl, s.label), questions };
}

export async function loadUserInput(files: File[], ddl: string): Promise<Loaded> {
  await reset();
  const db = await getEngine();
  for (const f of files) {
    const kind = fileKind(f.name);
    if (!kind) continue;
    await db.registerFile(f.name, new Uint8Array(await f.arrayBuffer()));
    const t = tableNameFromFile(f.name);
    await db.run(loadSql(t, f.name, kind));
    loadedNames.push(t);
  }
  return finish([...loadedNames], ddl.trim() ? ddl : undefined, files.length ? `${files.length} file${files.length === 1 ? '' : 's'}` : 'definitions');
}

export async function draftAll(loaded: Loaded, questions: Question[]): Promise<Question[]> {
  const db = await getEngine();
  const out: Question[] = [];
  for (const q of questions) {
    out.push(q.mapping ? q : { ...q, mapping: await draftMapping(q.text, loaded.ws.schema, loaded.ws.profiles, loaded.tables.length ? db : undefined) });
  }
  return out;
}

export async function runVerdicts(loaded: Loaded, questions: Question[]): Promise<AnalysedQuestion[]> {
  const db = await getEngine();
  return verdictsFor(loaded.ws, questions, loaded.links, db);
}
