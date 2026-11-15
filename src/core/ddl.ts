// A tolerant CREATE TABLE parser for Postgres/ANSI, Snowflake and BigQuery DDL.
// DuckDB's json_serialize_sql only serialises SELECT, and executing foreign DDL in DuckDB
// fails on warehouse types, so v1 parses DDL itself (ADR 0002).

import { normaliseType, type Column, type Table } from './schema.js';

export interface DdlProblem {
  statement: number;
  message: string;
}

export interface DdlResult {
  tables: Table[];
  problems: DdlProblem[];
}

function stripComments(sql: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Split on a delimiter at nesting depth 0, outside quotes. */
function splitTop(s: string, delim: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let angle = 0;
  let quote: string | null = null;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === '<') angle++;
    if (ch === '>' && angle > 0) angle--;
    if (ch === delim && depth === 0 && angle === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function unquote(id: string): string {
  const t = id.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith('`') && t.endsWith('`')) || (t.startsWith('[') && t.endsWith(']'))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Last part of a dotted name, respecting quotes: db.schema."My Table" -> My Table */
function lastNamePart(name: string): string {
  const parts: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (const ch of name.trim()) {
    if (quote) {
      cur += ch;
      if (ch === quote || (quote === '[' && ch === ']')) quote = null;
      continue;
    }
    if (ch === '"' || ch === '`' || ch === '[') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '.') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  const last = parts[parts.length - 1].trim();
  // BigQuery quotes the whole path in one pair of backticks: `proj.ds.table`
  if (last.startsWith('`') && last.includes('.')) return unquote(last).split('.').pop()!;
  return unquote(last);
}

function identList(s: string): string[] {
  return splitTop(s, ',').map((x) => unquote(x.trim()));
}

const HEADER =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL|LOCAL)\s+)?(?:TEMP(?:ORARY)?\s+|TRANSIENT\s+|VOLATILE\s+|EXTERNAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:[`"[][^`"\]]+[`"\]]|[\w$]+)(?:\s*\.\s*(?:[`"[][^`"\]]+[`"\]]|[\w$]+))*)\s*\(/i;

/** Read one identifier (quoted or bare) at the start of s. */
function readIdent(s: string): [string, string] | null {
  const t = s.trimStart();
  const m = t.match(/^("[^"]+"|`[^`]+`|\[[^\]]+\]|[\w$]+)/);
  if (!m) return null;
  return [unquote(m[1]), t.slice(m[1].length)];
}

/** Read a type expression: a word plus balanced (...) / <...> groups, plus multi-word suffixes. */
function readType(s: string): [string, string] {
  let rest = s;
  const word = rest.match(/^\s*([A-Za-z_]\w*)/);
  if (!word) return ['', s];
  let out = word[1];
  rest = rest.slice(word[0].length);
  const takeGroups = () => {
    while (/^\s*[(<]/.test(rest)) {
      const start = rest.search(/[(<]/);
      const open = rest[start];
      const close = open === '(' ? ')' : '>';
      let depth = 0;
      let j = start;
      for (; j < rest.length; j++) {
        if (rest[j] === open) depth++;
        if (rest[j] === close && --depth === 0) break;
      }
      out += rest.slice(start, j + 1);
      rest = rest.slice(j + 1);
    }
  };
  takeGroups();
  for (;;) {
    const suffix = rest.match(/^\s*(PRECISION|VARYING|(?:WITH|WITHOUT)\s+(?:LOCAL\s+)?TIME\s+ZONE)\b/i);
    if (!suffix) break;
    out += ' ' + suffix[1].replace(/\s+/g, ' ');
    rest = rest.slice(suffix[0].length);
    takeGroups();
  }
  return [out, rest];
}

function parseReferences(s: string): { table: string; column?: string } | null {
  const m = s.match(/REFERENCES\s+((?:[`"[][^`"\]]+[`"\]]|[\w$]+)(?:\s*\.\s*(?:[`"[][^`"\]]+[`"\]]|[\w$]+))*)\s*(?:\(([^)]*)\))?/i);
  if (!m) return null;
  return { table: lastNamePart(m[1]), column: m[2] ? identList(m[2])[0] : undefined };
}

export function parseDdl(sql: string): DdlResult {
  const tables: Table[] = [];
  const problems: DdlProblem[] = [];
  const statements = splitTop(stripComments(sql), ';')
    .map((s) => s.trim())
    .filter(Boolean);

  statements.forEach((stmt, idx) => {
    const n = idx + 1;
    const head = stmt.match(HEADER);
    if (!head) {
      if (/^\s*CREATE\s+.*\bTABLE\b/i.test(stmt)) {
        problems.push({ statement: n, message: `couldn't read the table name in "${stmt.slice(0, 60)}"` });
      // Setup and teardown around the definitions (DROP TABLE IF EXISTS, BEGIN/COMMIT, GRANT) aren't problems.
      } else if (!/^\s*(SET|USE|COMMENT|ALTER|DROP|BEGIN|COMMIT|START\s+TRANSACTION|GRANT|REVOKE|ANALYZE|VACUUM|SELECT\s+pg_catalog|CREATE\s+(SCHEMA|DATABASE|INDEX|UNIQUE\s+INDEX|VIEW|SEQUENCE|TYPE|EXTENSION|OR\s+REPLACE\s+VIEW|FUNCTION|TRIGGER))/i.test(stmt)) {
        problems.push({ statement: n, message: `skipped: not a CREATE TABLE ("${stmt.slice(0, 40)}")` });
      }
      return;
    }
    const name = lastNamePart(head[1]);
    const bodyStart = head[0].length;
    // find matching close paren
    let depth = 1;
    let j = bodyStart;
    let quote: string | null = null;
    for (; j < stmt.length; j++) {
      const ch = stmt[j];
      if (quote) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) {
      problems.push({ statement: n, message: `table ${name}: unbalanced parentheses` });
      return;
    }
    const body = stmt.slice(bodyStart, j);
    const table: Table = { name, source: 'ddl', columns: [] };
    const tableConstraints: string[] = [];

    for (const raw of splitTop(body, ',')) {
      const line = raw.trim();
      if (!line) continue;
      if (/^(CONSTRAINT\s+\S+\s+)?(PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|KEY|INDEX)\b/i.test(line)) {
        tableConstraints.push(line);
        continue;
      }
      const id = readIdent(line);
      if (!id) {
        problems.push({ statement: n, message: `table ${name}: couldn't read column line "${line.slice(0, 50)}"` });
        continue;
      }
      const [colName, afterName] = id;
      const [rawType, rest] = readType(afterName);
      if (!rawType) {
        problems.push({ statement: n, message: `table ${name}: no type for column "${colName}"` });
        continue;
      }
      const col: Column = {
        name: colName,
        rawType,
        type: normaliseType(rawType),
        pk: /\bPRIMARY\s+KEY\b/i.test(rest),
        unique: /\bUNIQUE\b/i.test(rest),
        notNull: /\bNOT\s+NULL\b/i.test(rest),
      };
      const ref = parseReferences(rest);
      if (ref) col.references = { table: ref.table, column: ref.column ?? 'id' };
      if (col.pk) {
        col.unique = true;
        col.notNull = true;
      }
      table.columns.push(col);
    }

    for (const c of tableConstraints) {
      const pk = c.match(/PRIMARY\s+KEY\s*\(([^)]*)\)/i);
      const uq = !pk && c.match(/UNIQUE\s*(?:KEY|INDEX)?\s*(?:[\w"`]+\s*)?\(([^)]*)\)/i);
      const fk = c.match(/FOREIGN\s+KEY\s*\(([^)]*)\)/i);
      if (pk || uq) {
        const cols = identList(((pk || uq) as RegExpMatchArray)[1]);
        if (cols.length === 1) {
          const col = table.columns.find((x) => x.name.toLowerCase() === cols[0].toLowerCase());
          if (col) {
            col.unique = true;
            if (pk) {
              col.pk = true;
              col.notNull = true;
            }
          }
        } else {
          (table.compositeKeys ??= []).push(cols);
        }
      }
      if (fk) {
        const cols = identList(fk[1]);
        const ref = parseReferences(c);
        if (ref && cols.length === 1) {
          const col = table.columns.find((x) => x.name.toLowerCase() === cols[0].toLowerCase());
          if (col) col.references = { table: ref.table, column: ref.column ?? cols[0] };
        }
      }
    }

    if (table.columns.length === 0) {
      problems.push({ statement: n, message: `table ${name}: no columns found` });
      return;
    }
    tables.push(table);
  });

  applyAfterwards(statements, tables, problems);
  return { tables, problems };
}

const NAME = '((?:[`"[][^`"\\]]+[`"\\]]|[\\w$]+)(?:\\s*\\.\\s*(?:[`"[][^`"\\]]+[`"\\]]|[\\w$]+))*)';

/**
 * Keys declared after the table: pg_dump and most migration tools write
 * ALTER TABLE ... ADD CONSTRAINT ... PRIMARY KEY / UNIQUE / FOREIGN KEY, and CREATE UNIQUE INDEX.
 */
function applyAfterwards(statements: string[], tables: Table[], problems: DdlProblem[]) {
  const find = (raw: string) => {
    const n = lastNamePart(raw).toLowerCase();
    return tables.find((t) => t.name.toLowerCase() === n);
  };
  const col = (t: Table, c: string) => t.columns.find((x) => x.name.toLowerCase() === c.toLowerCase());
  statements.forEach((stmt, idx) => {
    const alter = stmt.match(new RegExp(`^\\s*ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:IF\\s+EXISTS\\s+)?${NAME}\\s+(.*)$`, 'is'));
    if (alter) {
      const t = find(alter[1]);
      if (!t) return;
      for (const clause of splitTop(alter[2], ',')) {
        const pk = clause.match(/ADD\s+(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(([^)]*)\)/i);
        const uq = clause.match(/ADD\s+(?:CONSTRAINT\s+\S+\s+)?UNIQUE\s*\(([^)]*)\)/i);
        const fk = clause.match(/ADD\s+(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\s*\(([^)]*)\)/i);
        if (pk || uq) {
          const cols = identList((pk ?? uq)![1]);
          if (cols.length === 1) {
            const c = col(t, cols[0]);
            if (c) {
              c.unique = true;
              if (pk) c.pk = c.notNull = true;
            }
          } else (t.compositeKeys ??= []).push(cols);
        }
        if (fk) {
          const cols = identList(fk[1]);
          const ref = parseReferences(clause);
          const c = cols.length === 1 ? col(t, cols[0]) : undefined;
          if (c && ref) c.references = { table: ref.table, column: ref.column ?? cols[0] };
        }
      }
      return;
    }
    const ui = stmt.match(new RegExp(`^\\s*CREATE\\s+UNIQUE\\s+INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:\\S+\\s+)?ON\\s+(?:ONLY\\s+)?${NAME}\\s*(?:USING\\s+\\w+\\s*)?\\(([^)]*)\\)`, 'is'));
    if (ui) {
      const t = find(ui[1]);
      const cols = identList(ui[2]);
      if (t && cols.length === 1) {
        const c = col(t, cols[0]);
        if (c) c.unique = true;
      }
      return;
    }
    void idx;
    void problems;
  });
}
