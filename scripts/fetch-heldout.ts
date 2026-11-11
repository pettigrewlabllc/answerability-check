// Downloads the held-out public datasets and turns them into what a person would actually hand
// the tool: one CSV (or Parquet) per table, plus the original schema file where there is one.
// Output goes to heldout/data/<set>/, which is git-ignored (MovieLens may not be redistributed,
// and the taxi month is 50 MB). Questions and expected verdicts live in heldout/<set>/.
//
//   npx tsx scripts/fetch-heldout.ts
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'heldout', 'data');

const SOURCES = {
  pagilaSchema: 'https://raw.githubusercontent.com/devrimgunduz/pagila/master/pagila-schema.sql',
  pagilaData: 'https://raw.githubusercontent.com/devrimgunduz/pagila/master/pagila-data.sql',
  chinook: 'https://raw.githubusercontent.com/lerocha/chinook-database/master/ChinookDatabase/DataSources/Chinook_PostgreSql.sql',
  movielens: 'https://files.grouplens.org/datasets/movielens/ml-latest-small.zip',
  taxiZones: 'https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv',
  taxiTrips: 'https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2024-01.parquet',
};

async function download(url: string, to: string) {
  if (existsSync(to)) return;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  writeFileSync(to, Buffer.from(await res.arrayBuffer()));
}

const csvCell = (v: string | null) => (v === null ? '' : /[",\n\r]/.test(v) || v === '' ? `"${v.replace(/"/g, '""')}"` : v);
const csvRow = (cells: (string | null)[]) => cells.map(csvCell).join(',');

/** Postgres COPY text format: tab-separated, \N is null, backslash escapes. */
function unescapeCopy(v: string): string | null {
  if (v === '\\N') return null;
  return v.replace(/\\(.)/g, (_, c: string) => ({ t: '\t', n: '\n', r: '\r', '\\': '\\' })[c] ?? c);
}

function pagila(dir: string, dump: string) {
  const DROP_TABLES = new Set(['film_embedding']);
  const DROP_COLS = new Set(['fulltext', 'picture', 'password']);
  const tables = new Map<string, { cols: string[]; keep: number[]; rows: string[] }>();
  const lines = dump.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^COPY public\.(\w+) \(([^)]+)\) FROM stdin;$/.exec(lines[i]);
    if (!m) continue;
    // A pg_dump of the parent table is what a person would export; the monthly partitions fold into it.
    const name = m[1].replace(/^payment_p\d{4}_\d{2}$/, 'payment');
    const cols = m[2].split(', ');
    const keep = cols.map((c, j) => (DROP_COLS.has(c) ? -1 : j)).filter((j) => j >= 0);
    const t = tables.get(name) ?? { cols: keep.map((j) => cols[j]), keep, rows: [] };
    tables.set(name, t);
    for (i++; lines[i] !== '\\.'; i++) {
      const cells = lines[i].split('\t').map(unescapeCopy);
      t.rows.push(csvRow(keep.map((j) => cells[j])));
    }
  }
  for (const [name, t] of tables) {
    if (DROP_TABLES.has(name)) continue;
    writeFileSync(join(dir, `${name}.csv`), [csvRow(t.cols), ...t.rows].join('\n') + '\n');
  }
}

/** Chinook's Postgres script: CREATE TABLE ... then multi-row INSERT ... VALUES (...), (...); */
function chinook(dir: string, script: string) {
  const ddl = [...script.matchAll(/^(CREATE TABLE [\s\S]*?\);|ALTER TABLE [\s\S]*?;)$/gm)].map((m) => m[1]);
  writeFileSync(join(dir, 'schema.sql'), ddl.join('\n\n') + '\n');
  const out = new Map<string, { cols: string[]; rows: string[] }>();
  const re = /^INSERT INTO (\w+) \(([^)]+)\) VALUES\n([\s\S]*?);\n/gm;
  for (const m of script.matchAll(re)) {
    const t = out.get(m[1]) ?? { cols: m[2].split(', '), rows: [] };
    out.set(m[1], t);
    const body = m[3];
    let i = 0;
    while (i < body.length) {
      if (body[i] !== '(') {
        i++;
        continue;
      }
      i++;
      const cells: (string | null)[] = [];
      for (;;) {
        while (body[i] === ' ') i++;
        if (body[i] === 'N' && body[i + 1] === "'") i++;
        if (body[i] === "'") {
          let s = '';
          for (i++; ; i++) {
            if (body[i] === "'" && body[i + 1] === "'") {
              s += "'";
              i++;
            } else if (body[i] === "'") break;
            else s += body[i];
          }
          i++;
          cells.push(s);
        } else {
          let s = '';
          while (body[i] !== ',' && body[i] !== ')') s += body[i++];
          s = s.trim();
          cells.push(s.toUpperCase() === 'NULL' ? null : s);
        }
        while (body[i] === ' ') i++;
        if (body[i] === ',') {
          i++;
          continue;
        }
        i++; // ')'
        break;
      }
      t.rows.push(csvRow(cells));
    }
  }
  for (const [name, t] of out) writeFileSync(join(dir, `${name}.csv`), [csvRow(t.cols), ...t.rows].join('\n') + '\n');
}

const tmp = join(OUT, '.download');
mkdirSync(tmp, { recursive: true });
for (const [k, url] of Object.entries(SOURCES)) {
  process.stdout.write(`${k}… `);
  await download(url, join(tmp, k + url.slice(url.lastIndexOf('.'))));
}
console.log();

const set = (name: string) => {
  const d = join(OUT, name);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  return d;
};

{
  const d = set('pagila');
  pagila(d, readFileSync(join(tmp, 'pagilaData.sql'), 'utf8'));
  writeFileSync(join(d, 'schema.sql'), readFileSync(join(tmp, 'pagilaSchema.sql'), 'utf8'));
}
chinook(set('chinook'), readFileSync(join(tmp, 'chinook.sql'), 'utf8'));
{
  const d = set('movielens');
  execFileSync('unzip', ['-o', '-q', join(tmp, 'movielens.zip'), '-d', tmp]);
  for (const f of ['movies.csv', 'ratings.csv', 'tags.csv', 'links.csv']) renameSync(join(tmp, 'ml-latest-small', f), join(d, f));
}
{
  const d = set('nyc-taxi');
  writeFileSync(join(d, 'taxi_zones.csv'), readFileSync(join(tmp, 'taxiZones.csv')));
  writeFileSync(join(d, 'yellow_trips.parquet'), readFileSync(join(tmp, 'taxiTrips.parquet')));
}
for (const s of readdirSync(OUT).filter((s) => !s.startsWith('.'))) console.log(s, readdirSync(join(OUT, s)).join(' '));
