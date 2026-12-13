#!/usr/bin/env node
// answerability-check CLI: the same core as the web app, on @duckdb/node-api.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { linksFor, verdictsFor } from '../core/analyse.js';
import { draftMapping } from '../core/mapping.js';
import { draftWithModel } from '../core/model-draft.js';
import { checkRelationships, readSemanticModels, semanticAsDdl, type RelationshipCheck, type SemanticRead } from '../core/semantic.js';
import { questionsFromYaml, toYaml } from '../core/report.js';
import { isExcel } from '../core/excel.js';
import { loadFile, loadWorkbook } from '../core/load.js';
import { fileKind, tableNameFromFile } from '../core/runner.js';
import { buildWorkspace } from '../core/workspace.js';
import { DEFAULT_MODEL, geminiComplete } from '../engine/gemini.js';
import { connectSource, redact } from '../engine/connect.js';
import { nodeRunner } from '../engine/node.js';

const HELP = `answerability-check: can your data answer the question?

Usage:
  answerability-check --data <dir|file...> [--ddl schema.sql] --questions questions.yml [--out result.yml]
  answerability-check --ddl schema.sql --questions questions.yml
  answerability-check --connect "$DATABASE_URL" --questions questions.yml

Options:
  --data <path>       a folder of CSV/Parquet/JSON/Excel files, or a single file (repeatable)
  --ddl <file>        CREATE TABLE statements (Postgres/ANSI, Snowflake, BigQuery types)
  --connect <url>     read tables straight from a database, read-only: postgres://…, mysql://…,
                      sqlite:<file> or duckdb:<file>. Declared keys come along. Pass the URL
                      from an environment variable so the password stays out of your history.
  --schema <name>     which schema to read (default public for Postgres, main for DuckDB/SQLite)
  --tables <a,b,c>    only these tables
  --max-rows <n>      skip a table bigger than this rather than copying it (default 20,000,000)
  --views             read views too (off by default)
  --semantic <file>   dbt semantic models YAML (semantic_models:). Their entities become declared
                      keys, and each declared join is checked against the data (repeatable)
  --questions <file>  questions.yml with questions and, ideally, confirmed readings
  --out <file>        where to write the result (default: print to stdout)
  --draft-with-model  draft readings with Gemini instead of the rules (needs GEMINI_API_KEY;
                      sends table and column names and a few example values, never rows)
  --model <name>      which Gemini model (default ${DEFAULT_MODEL})

Questions without a confirmed reading get a drafted one and no verdict.
Edit the reading, set status: confirmed, and run again.`;

async function main() {
  const { values } = parseArgs({
    options: {
      data: { type: 'string', multiple: true },
      ddl: { type: 'string' },
      questions: { type: 'string' },
      out: { type: 'string' },
      'draft-with-model': { type: 'boolean' },
      connect: { type: 'string' },
      schema: { type: 'string' },
      tables: { type: 'string' },
      'max-rows': { type: 'string' },
      views: { type: 'boolean' },
      semantic: { type: 'string', multiple: true },
      model: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !values.questions || (!values.data && !values.ddl && !values.connect)) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  }
  const db = await nodeRunner();
  const tables: string[] = [];
  const sheetDir = mkdtempSync(join(tmpdir(), 'answerability-'));
  process.on('exit', () => rmSync(sheetDir, { recursive: true, force: true }));
  for (const p of values.data ?? []) {
    const abs = resolve(p);
    const files = statSync(abs).isDirectory() ? readdirSync(abs).sort().map((f) => join(abs, f)) : [abs];
    for (const f of files) {
      if (isExcel(f)) {
        const taken = new Set(tables);
        for (const r of await loadWorkbook(db, f, readFileSync(f), async (name, data) => {
          const p = join(sheetDir, name);
          writeFileSync(p, data);
          return p;
        }, taken)) {
          for (const w of r.warnings) console.error(`${r.file}: ${w}`);
          if (!r.ok) console.error(`${r.file}: skipped, ${r.error}`);
          else tables.push(r.table);
        }
        continue;
      }
      const kind = fileKind(f);
      if (!kind) continue;
      const name = tableNameFromFile(basename(f));
      const r = await loadFile(db, name, f, kind, statSync(f).size);
      for (const w of r.warnings) console.error(`${r.file}: ${w}`);
      if (!r.ok) {
        console.error(`${r.file}: skipped, ${r.error}`);
        continue;
      }
      tables.push(name);
    }
  }
  let connectedDdl = '';
  if (values.connect) {
    const t0 = Date.now();
    const r = await connectSource(db, values.connect, {
      schema: values.schema,
      tables: values.tables?.split(',').map((x) => x.trim()).filter(Boolean),
      maxRows: values['max-rows'] ? Number(values['max-rows']) : undefined,
      views: values.views,
    });
    for (const n of r.notes) console.error(n);
    console.error(`${redact(values.connect)}: ${r.tables.length} tables in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    tables.push(...r.tables);
    connectedDdl = r.ddl;
  }
  const semantic: SemanticRead = { models: [], relationships: [], refused: [], problems: [] };
  for (const f of values.semantic ?? []) {
    const r = readSemanticModels(readFileSync(resolve(f), 'utf8'));
    for (const k of ['models', 'relationships', 'refused', 'problems'] as const) (semantic[k] as unknown[]).push(...r[k]);
  }
  for (const p of semantic.problems) console.error(`semantic models: ${p}`);
  const ddlText = [connectedDdl, values.ddl ? readFileSync(resolve(values.ddl), 'utf8') : '', semantic.models.length ? semanticAsDdl(semantic) : ''].filter(Boolean).join('\n\n');
  const ddl = ddlText || undefined;
  const ws = await buildWorkspace(tables.length ? db : undefined, tables, ddl);
  for (const p of ws.problems) console.error(`ddl statement ${p.statement}: ${p.message}`);
  if (!existsSync(resolve(values.questions))) throw new Error(`no such file: ${values.questions}`);
  const questions = questionsFromYaml(readFileSync(resolve(values.questions), 'utf8'));
  const key = process.env.GEMINI_API_KEY;
  if (values['draft-with-model'] && !key) throw new Error('--draft-with-model needs GEMINI_API_KEY set');
  const complete = values['draft-with-model'] && key ? geminiComplete(key, values.model) : undefined;
  for (const q of questions) {
    if (q.mapping) continue;
    if (complete) {
      try {
        const { mapping, dropped } = await draftWithModel(q.text, ws.schema, ws.profiles, complete, tables.length ? db : undefined);
        if (dropped.length) console.error(`${q.id}: the model named things that aren't here, marked not held: ${dropped.join(', ')}`);
        q.mapping = mapping;
        continue;
      } catch (e) {
        console.error(`${q.id}: model draft failed (${e instanceof Error ? e.message : e}), using the rules`);
      }
    }
    q.mapping = await draftMapping(q.text, ws.schema, ws.profiles, tables.length ? db : undefined);
    if (q.mapping.unused_words?.length) console.error(`${q.id}: these words aren't in the drafted reading: ${q.mapping.unused_words.join(', ')}`);
  }
  const links = await linksFor(ws, db);
  let declared: RelationshipCheck[] | undefined;
  if (semantic.relationships.length) {
    declared = await checkRelationships(tables.length ? db : undefined, semantic, tables);
    for (const d of declared) console.error(`${d.status === 'holds' ? 'ok  ' : d.status === 'not_checked' ? '--  ' : 'FAIL'} ${d.detail}`);
    for (const r of semantic.refused) console.error(`note ${r.a} and ${r.b} share ${r.entity}, but ${r.why} isn't a join a semantic layer will make.`);
  }
  const analysed = await verdictsFor(ws, questions, links, db);
  const yaml = toYaml(ws, analysed, links, undefined, declared);
  if (values.out) {
    writeFileSync(resolve(values.out), yaml);
    for (const q of analysed) console.error(`${q.id}: ${q.verdict?.outcome ?? 'no verdict (reading not confirmed)'}  ${q.text}`);
  } else {
    process.stdout.write(yaml);
  }
  db.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
