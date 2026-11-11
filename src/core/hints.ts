// What would fix a missing piece: the nearest columns to a concept that isn't bound, and the
// key a table would need to carry to connect to another. Lookup only; the sentences are in verdict.ts.
import { nameTokens } from './links.js';
import type { TableProfile } from './profile.js';
import type { Schema } from './schema.js';

export interface HintContext {
  schema: Schema;
  profiles: Map<string, TableProfile>;
}

const FILLER = new Set(['the', 'a', 'an', 'of', 'by', 'per', 'for', 'and', 'or', 'our', 'each', 'total', 'average', 'number', 'count', 'in', 'on', 'to']);

/** Up to three `table.column` names that share a word (or a 4+ letter fragment) with the concept. */
export function nearestColumns(concept: string, ctx: HintContext): string[] {
  const want = nameTokens(concept).filter((t) => !FILLER.has(t));
  if (!want.length) return [];
  const scored: { name: string; s: number }[] = [];
  for (const t of ctx.schema.tables) {
    for (const c of t.columns) {
      const toks = nameTokens(c.name);
      let s = 0;
      for (const w of want) {
        if (toks.includes(w)) s += 2;
        else if (w.length >= 4 && toks.some((x) => x.length >= 4 && (x.includes(w) || w.includes(x)))) s += 1;
      }
      if (s > 0) scored.push({ name: `${t.name}.${c.name}`, s });
    }
  }
  return scored
    .sort((a, b) => b.s - a.s || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map((x) => x.name);
}

/** The column that identifies a table's rows: a declared key, else an id-named column that is unique in the data. */
export function keyColumn(table: string, ctx: HintContext): string | undefined {
  const t = ctx.schema.tables.find((x) => x.name === table);
  if (!t) return undefined;
  const pk = t.columns.find((c) => c.pk) ?? t.columns.find((c) => c.unique);
  if (pk) return pk.name;
  const p = ctx.profiles.get(table);
  const unique = (name: string) => (p?.columns.find((c) => c.column === name)?.uniq ?? 0) >= 0.98;
  return (
    t.columns.find((c) => /(^|_)id$|Id$|ID$/.test(c.name) && unique(c.name))?.name ??
    t.columns.find((c) => nameTokens(c.name).some((x) => ['id', 'key', 'code', 'uuid'].includes(x)) && unique(c.name))?.name
  );
}
