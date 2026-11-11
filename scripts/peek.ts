// Dev helper: print the links found in a sample folder.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeRunner } from '../src/engine/node';
import { fileKind, loadSql, tableNameFromFile } from '../src/core/runner';
import { buildWorkspace } from '../src/core/workspace';
import { detectLinks, sideLabel } from '../src/core/links';

const dir = resolve(process.argv[2]);
const ddlOnly = process.argv[3] === '--ddl';
const db = await nodeRunner();
const names: string[] = [];
if (!ddlOnly) for (const f of readdirSync(dir).sort()) {
  const k = fileKind(f); if (!k || f.endsWith('.sql')) continue;
  const t = tableNameFromFile(f); await db.run(loadSql(t, join(dir, f), k)); names.push(t);
}
const ddl = existsSync(join(dir, 'schema.sql')) && ddlOnly ? readFileSync(join(dir, 'schema.sql'), 'utf8') : undefined;
const t0 = Date.now();
const ws = await buildWorkspace(ddlOnly ? undefined : db, names, ddl);
const links = await detectLinks(ws.schema, ws.profiles, ddlOnly ? undefined : db);
for (const l of links) {
  const d = l.data;
  console.log(l.id, sideLabel(l.a), '<->', sideLabel(l.b), l.class, `a→b:${l.class_from_a.cls}${l.class_from_a.fanout ? '(fan)' : ''}${l.class_from_a.natural_key ? '(nat)' : ''}`, `b→a:${l.class_from_b.cls}${l.class_from_b.fanout ? '(fan)' : ''}`,
    d ? `ma=${d.matched_rows_a} mb=${d.matched_rows_b} ua=${d.uniq_a} ub=${d.uniq_b} norm=${d.needs_normalisation ?? '-'} ex=${d.unmatched_examples_a.slice(0, 3).join(' | ')}` : JSON.stringify(l.ddl));
}
console.log('ms', Date.now() - t0);
