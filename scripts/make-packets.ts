// Builds blind packets for the independent labeller and the DDL-only LLM baseline.
// Writes outside the repo (path given as argument) so a subagent never loads this repo's CLAUDE.md.
// Packets carry no expected verdicts, reason codes or thresholds.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { nodeRunner } from '../src/engine/node';
import { fileKind, loadSql, tableNameFromFile } from '../src/core/runner';
import { profileTable } from '../src/core/profile';

const out = resolve(process.argv[2]);
const casesDir = join(import.meta.dirname, '..', 'fixtures', 'cases');
mkdirSync(out, { recursive: true });
for (const id of readdirSync(casesDir).sort()) {
  const dir = join(casesDir, id);
  const meta = parse(readFileSync(join(dir, 'case.yml'), 'utf8'));
  const src = meta.data_from ? resolve(dir, meta.data_from) : dir;
  const pd = join(out, id);
  mkdirSync(join(pd, 'data'), { recursive: true });
  let ddl = existsSync(join(dir, 'schema.sql')) ? readFileSync(join(dir, 'schema.sql'), 'utf8') : '';
  const files = readdirSync(src).filter((f) => fileKind(f) === 'csv').sort();
  if (files.length) {
    const db = await nodeRunner();
    const parts: string[] = [];
    for (const f of files) {
      cpSync(join(src, f), join(pd, 'data', f));
      const t = tableNameFromFile(f);
      await db.run(loadSql(t, join(src, f), 'csv'));
      const p = await profileTable(db, t);
      parts.push(`CREATE TABLE ${t} (\n${p.columns.map((c) => `  ${c.column} ${c.inferredType === 'int' ? 'BIGINT' : c.inferredType === 'decimal' ? 'DOUBLE' : c.inferredType === 'date' ? 'DATE' : 'VARCHAR'}`).join(',\n')}\n);`);
    }
    db.close();
    ddl = parts.join('\n');
  }
  writeFileSync(join(pd, 'schema.sql'), ddl);
  writeFileSync(join(pd, 'question.yml'), stringify({ question: meta.question, has_data: files.length > 0, confirmed_reading: meta.mapping }, { lineWidth: 0 }));
}
console.log('packets in', out);
