#!/usr/bin/env node
// answerability-check CLI: the same core as the web app, on @duckdb/node-api.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { linksFor, verdictsFor } from '../core/analyse.js';
import { draftMapping } from '../core/mapping.js';
import { draftWithModel } from '../core/model-draft.js';
import { questionsFromYaml, toYaml } from '../core/report.js';
import { isExcel } from '../core/excel.js';
import { loadFile, loadWorkbook } from '../core/load.js';
import { fileKind, tableNameFromFile } from '../core/runner.js';
import { buildWorkspace } from '../core/workspace.js';
import { DEFAULT_MODEL, geminiComplete } from '../engine/gemini.js';
import { nodeRunner } from '../engine/node.js';

const HELP = `answerability-check: can your data answer the question?

Usage:
  answerability-check --data <dir|file...> [--ddl schema.sql] --questions questions.yml [--out result.yml]
  answerability-check --ddl schema.sql --questions questions.yml

Options:
  --data <path>       a folder of CSV/Parquet/JSON/Excel files, or a single file (repeatable)
  --ddl <file>        CREATE TABLE statements (Postgres/ANSI, Snowflake, BigQuery types)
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
      model: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !values.questions || (!values.data && !values.ddl)) {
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
  const ddl = values.ddl ? readFileSync(resolve(values.ddl), 'utf8') : undefined;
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
  }
  const links = await linksFor(ws, db);
  const analysed = await verdictsFor(ws, questions, links, db);
  const yaml = toYaml(ws, analysed, links);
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
