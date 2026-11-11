// Turns loaded files and pasted DDL into one schema plus profiles. Shared by web and CLI.
import { parseDdl, type DdlProblem } from './ddl.js';
import { profileTable, tableFromProfile, type TableProfile } from './profile.js';
import type { QueryRunner } from './runner.js';
import type { Schema, Table } from './schema.js';

export interface Workspace {
  schema: Schema;
  profiles: Map<string, TableProfile>;
  problems: DdlProblem[];
  mode: 'data' | 'ddl' | 'both';
}

/**
 * dataTables: names of tables already loaded into the runner (via loadSql).
 * ddl: pasted CREATE TABLE text, optional.
 */
export async function buildWorkspace(db: QueryRunner | undefined, dataTables: string[], ddl?: string): Promise<Workspace> {
  const profiles = new Map<string, TableProfile>();
  const tables = new Map<string, Table>();
  if (db) {
    for (const name of [...dataTables].sort()) {
      const p = await profileTable(db, name);
      profiles.set(name, p);
      tables.set(name.toLowerCase(), tableFromProfile(p));
    }
  }
  let problems: DdlProblem[] = [];
  let hasDdl = false;
  if (ddl && ddl.trim()) {
    const r = parseDdl(ddl);
    problems = r.problems;
    hasDdl = r.tables.length > 0;
    for (const t of r.tables) {
      const existing = tables.get(t.name.toLowerCase());
      if (!existing) {
        tables.set(t.name.toLowerCase(), t);
        continue;
      }
      // Both: numbers from data, declared keys from DDL.
      existing.source = 'both';
      for (const dc of t.columns) {
        const col = existing.columns.find((c) => c.name.toLowerCase() === dc.name.toLowerCase());
        if (!col) continue;
        col.pk = col.pk || dc.pk;
        col.references = dc.references ?? col.references;
        col.rawType = dc.rawType;
      }
    }
  }
  const schema: Schema = { tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  const hasData = profiles.size > 0;
  return { schema, profiles, problems, mode: hasData && hasDdl ? 'both' : hasData ? 'data' : 'ddl' };
}
