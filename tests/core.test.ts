import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linksFor, verdictsFor } from '../src/core/analyse';
import { directedClass, THRESHOLDS, type DataEvidence } from '../src/core/links';
import { draftMapping, type Mapping } from '../src/core/mapping';
import { questionsFromYaml, toYaml } from '../src/core/report';
import { loadSql, type QueryRunner } from '../src/core/runner';
import { buildWorkspace } from '../src/core/workspace';
import { computeVerdict } from '../src/core/verdict';
import { nodeRunner } from '../src/engine/node';

let db: QueryRunner & { close(): void };
beforeAll(async () => {
  db = await nodeRunner();
});
afterAll(() => db.close());

async function tables(defs: Record<string, string>) {
  for (const [name, sql] of Object.entries(defs)) await db.run(`CREATE OR REPLACE TABLE ${name} AS ${sql}`);
  return buildWorkspace(db, Object.keys(defs));
}

const ev = (o: Partial<DataEvidence>): DataEvidence => ({
  rows_a: 100, rows_b: 100, distinct_a: 100, distinct_b: 100, uniq_a: 1, uniq_b: 1,
  containment_a_in_b: 1, containment_b_in_a: 1, matched_rows_a: 1, matched_rows_b: 1,
  matched_rows_a_n: 100, matched_rows_b_n: 100, null_rows_a: 0, null_rows_b: 0, unmatched_examples_a: [], unmatched_examples_b: [], ...o,
});

describe('directedClass', () => {
  const c = { declared: false, nameMatch: true };
  it('key, weak, broken by the driving side match rate', () => {
    expect(directedClass('a', c, false, ev({ uniq_a: 0.3, matched_rows_a: 0.97 }), undefined).cls).toBe('key');
    expect(directedClass('a', c, false, ev({ uniq_a: 0.3, matched_rows_a: 0.6 }), undefined).cls).toBe('weak');
    expect(directedClass('a', c, false, ev({ uniq_a: 0.3, matched_rows_a: 0.3 }), undefined).cls).toBe('broken');
  });
  it('is directional: 100% one way, 60% the other', () => {
    const e = ev({ matched_rows_a: 1, matched_rows_b: 0.6 });
    expect(directedClass('a', c, false, e, undefined).cls).toBe('key');
    expect(directedClass('b', c, false, e, undefined).cls).toBe('weak');
  });
  it('same name, values barely overlap: name collision', () => {
    expect(directedClass('a', c, false, ev({ containment_a_in_b: 0.01, containment_b_in_a: 0.02, matched_rows_a: 0 }), undefined).cls).toBe('name_collision');
  });
  it('email: entity match unless unique on the far side and nearly all rows match', () => {
    expect(directedClass('a', c, true, ev({ uniq_a: 0.5, uniq_b: 0.9, matched_rows_a: 0.97 }), undefined).cls).toBe('entity_match');
    const nat = directedClass('a', c, true, ev({ uniq_a: 0.5, uniq_b: 1, matched_rows_a: 0.97 }), undefined);
    expect(nat.cls).toBe('key');
    expect(nat.natural_key).toBe(true);
  });
  it('one-to-many is a fan-out from the one side', () => {
    const d = directedClass('a', c, false, ev({ uniq_a: 1, uniq_b: 0.3, matched_rows_a: 1 }), undefined);
    expect(d.fanout).toBe(true);
  });
  it('DDL: declared FK is declared, shared non-key name is many-to-many, email is entity match', () => {
    const ddl = (o: object) => ({ declared_fk: false, a_is_key: false, b_is_key: false, name_match: true, type_match: true, ...o });
    expect(directedClass('a', { declared: true, nameMatch: true }, false, undefined, ddl({ declared_fk: true, b_is_key: true })).cls).toBe('declared');
    expect(directedClass('a', c, false, undefined, ddl({})).cls).toBe('many_to_many');
    expect(directedClass('a', c, true, undefined, ddl({})).cls).toBe('entity_match');
  });
});

describe('links on real tables', () => {
  it('finds a derived composite key on raw text (leading zeros kept)', async () => {
    const ws = await tables({
      pop: `SELECT * FROM (VALUES ('01','001','A County'),('01','003','B County'),('02','001','C County'),('09','110','New Region')) t(STATE, COUNTY, CTYNAME)`,
      gaz: `SELECT * FROM (VALUES ('01001'),('01003'),('02001'),('09001')) t(GEOID)`,
    });
    const links = await linksFor(ws, db);
    const l = links.find((x) => x.a.columns.length === 2)!;
    expect(l.a.columns).toEqual(['STATE', 'COUNTY']);
    expect(l.data!.matched_rows_a).toBe(0.75);
    expect(l.data!.unmatched_examples_a[0]).toBe('09110 · New Region');
  });

  it('flags same name, different values and never uses it as a path', async () => {
    const ws = await tables({
      crm: `SELECT range + 1000 AS account_id FROM range(200)`,
      helpdesk: `SELECT range AS ticket_id, 900000 + (range % 50) AS account_id FROM range(300)`,
    });
    const links = await linksFor(ws, db);
    expect(links.find((l) => l.a.columns[0] === 'account_id')!.class).toBe('name_collision');
    const m: Mapping = {
      status: 'confirmed', drafted_by: 'person',
      measure: { concept: 'tickets', kind: 'count_distinct', status: 'bound', binding: 'helpdesk.ticket_id' },
      entities: [{ concept: 'account', status: 'bound', binding: 'crm' }], filters: [], grain: [],
    };
    const v = await computeVerdict(m, links, ws.mode, db);
    expect(v.outcome).toBe('not_answerable');
    expect(v.reasons[0].code).toBe('NO_PATH');
  });

  it('records lower/trim normalisation when it lifts matches', async () => {
    const ws = await tables({
      people: `SELECT 'p' || range || '@x.com' AS email, range AS person_id FROM range(100)`,
      logins: `SELECT CASE WHEN range % 4 = 0 THEN upper('p' || range || '@x.com') ELSE 'p' || range || '@x.com' END AS email FROM range(100)`,
    });
    const links = await linksFor(ws, db);
    const l = links.find((x) => x.a.columns[0] === 'email')!;
    expect(l.data!.needs_normalisation).toBe('lower_trim');
    expect(l.data!.normalised_matched_rows_b).toBe(1);
  });
});

describe('verdict rules', () => {
  it('empty keys are "not linked", not failed matches', async () => {
    const ws = await tables({
      people: `SELECT range + 1 AS person_id, 'P' || range AS person_name FROM range(50)`,
      committees: `SELECT range AS cmte_id, CASE WHEN range < 30 THEN range % 50 + 1 ELSE NULL END AS person_id FROM range(100)`,
    });
    const links = await linksFor(ws, db);
    const l = links.find((x) => x.a.columns[0] === 'person_id' || x.b.columns[0] === 'person_id')!;
    const m: Mapping = {
      status: 'confirmed', drafted_by: 'person',
      measure: { concept: 'committees', kind: 'count_distinct', status: 'bound', binding: 'committees.cmte_id' },
      entities: [], filters: [], grain: [{ concept: 'person', status: 'bound', binding: 'people.person_name' }],
    };
    const v = await computeVerdict(m, links, 'data', db);
    expect(v.outcome).toBe('answerable');
    expect(v.reasons.find((r) => r.code === 'NULL_KEYS')!.detail).toContain('70 of 100');
    void l;
  });

  it('a filter can break a link that works overall', async () => {
    const ws = await tables({
      facts: `SELECT * FROM (VALUES ('a','east',10),('b','east',20),('c','west',30),('d','west',40)) t(code, region, n)`,
      dim: `SELECT * FROM (VALUES ('a',1.0),('b',2.0),('c',3.0),('d',4.0),('z',9.0)) t(code, area)`,
    });
    // make west unmatched
    await db.run(`DELETE FROM dim WHERE code IN ('c','d')`);
    const links = await linksFor(ws, db);
    const base: Mapping = {
      status: 'confirmed', drafted_by: 'person',
      measure: { concept: 'n', kind: 'sum', status: 'bound', binding: 'facts.n' },
      entities: [{ concept: 'area', status: 'bound', binding: 'dim.area' }], filters: [], grain: [],
    };
    const all = await computeVerdict(base, links, 'data', db);
    expect(all.outcome).toBe('partly'); // 50% overall → weak
    const west = await computeVerdict({ ...base, filters: [{ concept: 'west', status: 'bound', binding: 'facts.region', op: '=', value: 'west', applied: true }] }, links, 'data', db);
    expect(west.outcome).toBe('not_answerable');
    expect(west.reasons.map((r) => r.code)).toContain('FILTER_BREAKS_LINK');
  });

  it('range and last-N-days filters apply in SQL', async () => {
    const ws = await tables({
      customers: `SELECT range + 1 AS customer_id, ['a','b'][1 + range % 2] AS segment FROM range(100)`,
      // older orders all find their customer; the newest 30 days point at a customer table that wasn't refreshed
      orders: `SELECT range AS order_id, DATE '2025-01-01' + CAST(range AS INTEGER) AS ordered_on, CASE WHEN range >= 335 THEN 5000 + range ELSE 1 + range % 100 END AS customer_id, range * 1.0 AS total FROM range(365)`,
    });
    const links = await linksFor(ws, db);
    const base: Mapping = {
      status: 'confirmed', drafted_by: 'person',
      measure: { concept: 'value', kind: 'sum', status: 'bound', binding: 'orders.total' },
      entities: [], filters: [], grain: [{ concept: 'segment', status: 'bound', binding: 'customers.segment' }],
    };
    // overall 335 of 365 match (91.8%): a key that leaks
    expect((await computeVerdict(base, links, 'data', db)).outcome).toBe('partly');
    const recent = { ...base, filters: [{ concept: 'recent', status: 'bound' as const, binding: 'orders.ordered_on', op: 'last_days' as const, value: '30', applied: true }] };
    const v = await computeVerdict(recent, links, 'data', db);
    expect(v.outcome).toBe('not_answerable');
    expect(v.reasons[0].code).toBe('FILTER_BREAKS_LINK');
    const early = { ...base, filters: [{ concept: 'early', status: 'bound' as const, binding: 'orders.ordered_on', op: '<' as const, value: '2025-06-01', applied: true }] };
    expect((await computeVerdict(early, links, 'data', db)).outcome).toBe('answerable');
    const big = { ...base, filters: [{ concept: 'big', status: 'bound' as const, binding: 'orders.total', op: '>=' as const, value: '340', applied: true }] };
    expect((await computeVerdict(big, links, 'data', db)).outcome).toBe('not_answerable');
  });

  it('DDL-only never says answerable', async () => {
    const ws = await buildWorkspace(undefined, [], 'CREATE TABLE a (id int primary key, n int); CREATE TABLE b (id int primary key, a_id int references a(id));');
    const links = await linksFor(ws);
    const m: Mapping = {
      status: 'confirmed', drafted_by: 'person',
      measure: { concept: 'n', kind: 'sum', status: 'bound', binding: 'a.n' }, entities: [], filters: [], grain: [],
    };
    expect((await computeVerdict(m, links, ws.mode)).outcome).toBe('answerable_unverified');
    expect(links.map((l) => `${l.a.table}.${l.a.columns[0]}-${l.b.table}.${l.b.columns[0]}`)).toEqual(['a.id-b.a_id']); // no bare id = id link
    const m2: Mapping = { ...m, measure: { concept: 'a', kind: 'count_distinct', status: 'bound', binding: 'a.id' }, entities: [{ concept: 'b', status: 'bound', binding: 'b' }] };
    const v2 = await computeVerdict(m2, links, ws.mode);
    expect(v2.outcome).toBe('answerable_unverified');
    expect(v2.reasons[0].code).toBe('UNVERIFIED');
    // summing across a one-to-many join double counts: that's a fan-out, so partly
    const v3 = await computeVerdict({ ...m2, measure: { concept: 'n', kind: 'sum', status: 'bound', binding: 'a.n' } }, links, ws.mode);
    expect(v3.reasons.map((r) => r.code)).toContain('FANOUT');
  });

  it('absent measure, absent grain, derivable concept', async () => {
    const ws = await buildWorkspace(undefined, [], 'CREATE TABLE a (id int primary key, n int);');
    const m: Mapping = {
      status: 'confirmed', drafted_by: 'person',
      measure: { concept: 'n', kind: 'sum', status: 'bound', binding: 'a.n' }, entities: [], filters: [],
      grain: [{ concept: 'region', status: 'absent' }],
    };
    expect((await computeVerdict(m, [], 'ddl')).reasons.map((r) => r.code)).toEqual(['GRAIN_UNAVAILABLE']);
    const absent = { ...m, measure: { ...m.measure, status: 'absent' as const, binding: undefined } };
    expect((await computeVerdict(absent, [], 'ddl')).outcome).toBe('not_answerable');
    void ws;
  });

  it('no verdict without a confirmed reading', async () => {
    const ws = await buildWorkspace(undefined, [], 'CREATE TABLE a (id int primary key, n int);');
    const out = await verdictsFor(ws, [{ id: 'q1', text: 'x', mapping: { status: 'draft', drafted_by: 'rules', measure: { concept: 'n', kind: 'sum', status: 'bound', binding: 'a.n' }, entities: [], filters: [], grain: [] } }], []);
    expect(out[0].verdict).toBeUndefined();
  });
});

describe('samples end to end', () => {
  const root = join(import.meta.dirname, '..', 'samples');
  async function run(dir: string, files: string[], ddl?: string) {
    const r = await nodeRunner();
    for (const f of files) await r.run(loadSql(f.replace('.csv', ''), join(root, dir, f), 'csv'));
    const ws = await buildWorkspace(files.length ? r : undefined, files.map((f) => f.replace('.csv', '')), ddl);
    const qs = questionsFromYaml(readFileSync(join(root, dir, 'questions.yml'), 'utf8'));
    const links = await linksFor(ws, r);
    const out = await verdictsFor(ws, qs, links, r);
    const yaml = toYaml(ws, out, links);
    r.close();
    return { out, yaml };
  }
  const counties = ['county_gazetteer_2020.csv', 'county_population_2023.csv', 'state_population_2023.csv'];
  const devices = ['consumer_users.csv', 'crm_accounts.csv', 'crm_contacts.csv', 'crm_organizations.csv', 'device_telemetry.csv', 'support_tickets.csv'];

  it('US counties: the Connecticut pair', async () => {
    const { out, yaml } = await run('us-counties', counties);
    expect(out.map((q) => q.verdict?.outcome)).toEqual(['answerable', 'not_answerable', 'answerable', 'partly', 'not_answerable']);
    expect(out[0].verdict!.reasons.find((r) => r.code === 'DROPS_ROWS')!.detail).toContain('Capitol Planning Region');
    // nobody asked about Connecticut, and the tool says it anyway
    expect(out[0].verdict!.reasons.find((r) => r.code === 'SEGMENT_DROPS')!.detail).toMatch(/Every row that falls out is STNAME = Connecticut\. That's all 9 of its rows.*3,617,176/);
    expect(out[1].verdict!.reasons[0].code).toBe('FILTER_BREAKS_LINK');
    expect(yaml).toContain('class: name_collision'); // gazetteer NAME vs state NAME
  });

  it('device fleet: data and definitions disagree on the helpdesk ids', async () => {
    const data = await run('device-fleet', devices);
    expect(data.out.map((q) => q.verdict?.outcome)).toEqual(['needs_entity_matching', 'answerable', 'answerable', 'not_answerable', 'partly']);
    // counts and percentages agree, and the same-name trap is named
    expect(JSON.stringify(data.out[0].verdict!.reasons)).toContain('2,060 of 6,000 device_telemetry rows with a key match as stored (34.3%)');
    expect(data.out[3].verdict!.reasons.find((r) => r.code === 'NO_PATH')!.detail).toContain('same name, different IDs');
    const ddl = await run('device-fleet', [], readFileSync(join(root, 'device-fleet', 'schema.sql'), 'utf8'));
    expect(ddl.out.map((q) => q.verdict?.outcome)).toEqual(['needs_entity_matching', 'answerable_unverified', 'answerable_unverified', 'answerable_unverified', 'partly']);
  });

  it('questions.yml is byte-identical across runs and round-trips', async () => {
    const a = await run('us-counties', counties);
    const b = await run('us-counties', counties);
    expect(a.yaml).toBe(b.yaml);
    const back = questionsFromYaml(a.yaml);
    expect(back[1].mapping!.filters[0].value).toBe('Connecticut');
  });
  it('a filter that changes nothing does not "break" an attribute-only link', async () => {
    const r = await nodeRunner();
    for (const f of devices) await r.run(loadSql(f.replace('.csv', ''), join(root, 'device-fleet', f), 'csv'));
    const ws = await buildWorkspace(r, devices.map((f) => f.replace('.csv', '')));
    const links = await linksFor(ws, r);
    const q = {
      id: 'q1',
      text: 'How many active devices does each enterprise organization have?',
      mapping: {
        status: 'confirmed' as const,
        drafted_by: 'person' as const,
        measure: { concept: 'devices', status: 'bound' as const, binding: 'device_telemetry.device_guid', kind: 'count_distinct' as const },
        entities: [],
        filters: [
          { concept: 'enterprise', status: 'bound' as const, binding: 'crm_organizations.segment', op: '=' as const, value: 'enterprise', applied: true },
          { concept: 'active', status: 'bound' as const, binding: 'device_telemetry.last_seen_at', op: 'last_days' as const, value: '30', applied: true },
        ],
        grain: [{ concept: 'organization', status: 'bound' as const, binding: 'crm_organizations.org_name' }],
      },
    };
    const [out] = await verdictsFor(ws, [q], links, r);
    r.close();
    expect(out.verdict!.outcome).toBe('needs_entity_matching');
    expect(out.verdict!.reasons.map((x) => x.code)).not.toContain('FILTER_BREAKS_LINK');
  });
  it('a saved questions.yml, loaded again, gives the same file back', async () => {
    for (const [dir, files] of [['us-counties', counties], ['device-fleet', devices]] as const) {
      const first = await run(dir, [...files]);
      const r = await nodeRunner();
      for (const f of files) await r.run(loadSql(f.replace('.csv', ''), join(root, dir, f), 'csv'));
      const ws = await buildWorkspace(r, files.map((f) => f.replace('.csv', '')));
      const links = await linksFor(ws, r);
      const again = toYaml(ws, await verdictsFor(ws, questionsFromYaml(first.yaml), links, r), links);
      r.close();
      expect(again).toBe(first.yaml);
    }
  });
  it('keeps every question in the file, and reads numeric filter values as text', () => {
    const qs = questionsFromYaml(
      `questions:\n${Array.from({ length: 7 }, (_, i) => `  - id: q${i + 1}\n    text: Q${i + 1}\n`).join('')}` +
        `  - id: q8\n    text: cash trips\n    mapping:\n      status: confirmed\n      measure: { concept: trips, status: bound, binding: t.id, kind: count }\n      filters:\n        - { concept: cash, status: bound, binding: t.payment_type, op: "=", value: 2, applied: true }\n`,
    );
    expect(qs).toHaveLength(8);
    expect(qs[7].mapping!.filters[0].value).toBe('2');
  });
});

describe('draftMapping', () => {
  it('drafts a measure, a grain and a value filter', async () => {
    const ws = await tables({
      county_population: `SELECT * FROM (VALUES ('Connecticut','Capitol', 10),('Texas','Travis', 20)) t(STNAME, CTYNAME, POPESTIMATE2023)`,
    });
    const m = await draftMapping('What is the total population by county in Connecticut?', ws.schema, ws.profiles, db);
    expect(m.status).toBe('draft');
    expect(m.measure).toMatchObject({ kind: 'sum', binding: 'county_population.POPESTIMATE2023' });
    expect(m.grain[0]).toMatchObject({ concept: 'county', binding: 'county_population.CTYNAME' });
    expect(m.filters[0]).toMatchObject({ value: 'Connecticut', binding: 'county_population.STNAME', applied: true });
  });
  it('marks an unknown concept absent', async () => {
    const ws = await tables({ devices: `SELECT 'x' AS device_id` });
    const m = await draftMapping('How many devices does each sales territory have?', ws.schema, ws.profiles, db);
    expect(m.measure.binding).toBe('devices.device_id');
    expect(m.grain[0].status).toBe('absent');
  });
});

void THRESHOLDS;

describe('role-prefixed keys', () => {
  it('splits acronyms and matches a role in front of a key name', async () => {
    const { nameTokens, namesMatch } = await import('../src/core/links');
    expect(nameTokens('PULocationID')).toEqual(['pu', 'location', 'id']);
    expect(namesMatch('yellow_trips', 'PULocationID', 'taxi_zones', 'LocationID')).toBe(true);
    expect(namesMatch('accounts', 'parent_account_id', 'accounts_dim', 'account_id')).toBe(true);
    // codes and bare ids don't get the role rule
    expect(namesMatch('invoice', 'billing_postal_code', 'customer', 'postal_code')).toBe(false);
    expect(namesMatch('a', 'owner_id', 'b', 'id')).toBe(false);
  });
});

describe('coincidental integers (adversarial review, 2026-12-13)', () => {
  it('two plain number columns that happen to overlap are not a key; a real id pair still is', async () => {
    const r = await nodeRunner();
    await r.run(`CREATE TABLE film AS SELECT CAST(i AS VARCHAR) AS film_id, CAST(40 + i % 150 AS VARCHAR) AS length, CAST(3 + i % 5 AS VARCHAR) AS rental_duration FROM range(1, 501) t(i)`);
    await r.run(`CREATE TABLE rental AS SELECT CAST(i AS VARCHAR) AS rental_id, CAST(1 + i % 500 AS VARCHAR) AS film_id, CAST(i % 2 AS VARCHAR) AS active FROM range(1, 2001) t(i)`);
    await r.run(`CREATE TABLE language AS SELECT CAST(i AS VARCHAR) AS language_id, 'L' || i AS name FROM range(1, 7) t(i)`);
    const ws = await buildWorkspace(r, ['film', 'rental', 'language']);
    const links = await linksFor(ws, r);
    r.close();
    const pairs = links.map((l) => `${l.a.table}.${l.a.columns[0]}=${l.b.table}.${l.b.columns[0]}`);
    expect(pairs).toContain('film.film_id=rental.film_id');
    expect(pairs.filter((p) => /length|rental_duration|active|language_id/.test(p))).toEqual([]);
  });
});

describe('two ways to join the same tables (adversarial review, 2026-12-13)', () => {
  const read = (concept: string, extra: { concept: string; status: 'bound'; binding: string }[] = []) => ({
    id: 'q',
    text: concept,
    mapping: {
      status: 'confirmed' as const,
      drafted_by: 'person' as const,
      measure: { concept: 'trips', status: 'bound' as const, binding: 'trips.trip_id', kind: 'count' as const },
      entities: extra,
      filters: [],
      grain: [{ concept, status: 'bound' as const, binding: 'zones.Borough' }],
    },
  });
  it('says so and caps at partly, unless the reading picks one by its words or a column', async () => {
    const r = await nodeRunner();
    await r.run(`CREATE TABLE zones AS SELECT CAST(i AS VARCHAR) AS LocationID, 'B' || (i % 5) AS Borough FROM range(1, 51) t(i)`);
    await r.run(`CREATE TABLE trips AS SELECT CAST(i AS VARCHAR) AS trip_id, CAST(1 + i % 50 AS VARCHAR) AS PULocationID, CAST(1 + (i * 7) % 50 AS VARCHAR) AS DOLocationID FROM range(1, 1001) t(i)`);
    const ws = await buildWorkspace(r, ['zones', 'trips']);
    const links = await linksFor(ws, r);
    const [vague, pickup, byColumn] = await verdictsFor(ws, [read('borough'), read('pickup borough'), read('borough', [{ concept: 'drop-off', status: 'bound', binding: 'trips.DOLocationID' }])], links, r);
    r.close();
    expect(vague.verdict!.outcome).toBe('partly');
    expect(vague.verdict!.reasons.find((x) => x.code === 'AMBIGUOUS_JOIN')!.detail).toContain('connect two ways');
    expect(pickup.verdict!.outcome).toBe('answerable');
    const tripCol = (q: typeof pickup) => {
      const l = links.find((x) => x.id === q.verdict!.path[0].link)!;
      return (l.a.table === 'trips' ? l.a : l.b).columns[0];
    };
    expect(tripCol(pickup)).toBe('PULocationID');
    expect(byColumn.verdict!.outcome).toBe('answerable');
    expect(tripCol(byColumn)).toBe('DOLocationID');
  });
});

describe('words the draft leaves out (adversarial review, 2026-12-13)', () => {
  it('names them, and reads a two-letter code typed in capitals', async () => {
    const ws = await tables({
      county_population: `SELECT * FROM (VALUES ('Connecticut','CT','Capitol', 10),('Texas','TX','Travis', 20)) t(STNAME, ST, CTYNAME, POPESTIMATE2023)`,
    });
    const a = await draftMapping('What is the population density of each Connecticut county?', ws.schema, ws.profiles, db);
    expect(a.unused_words).toEqual(['density']);
    const b = await draftMapping('What is the total population of each county in CT?', ws.schema, ws.profiles, db);
    expect(b.filters.map((f) => f.value)).toContain('CT');
    expect(b.unused_words).toBeUndefined();
  });
});

describe('filters (adversarial review, 2026-12-13)', () => {
  const root = join(import.meta.dirname, '..', 'samples', 'us-counties');
  const files = ['county_gazetteer_2020', 'county_population_2023', 'state_population_2023'];
  const q = (id: string, filter: { binding: string; value: string }, grain = 'county_population_2023.CTYNAME') => ({
    id,
    text: id,
    mapping: {
      status: 'confirmed' as const,
      drafted_by: 'person' as const,
      measure: { concept: 'population', status: 'bound' as const, binding: 'county_population_2023.POPESTIMATE2023', kind: 'sum' as const },
      entities: [{ concept: 'land area', status: 'bound' as const, binding: 'county_gazetteer_2020.ALAND_SQMI' }],
      filters: [{ concept: 'place', status: 'bound' as const, op: '=' as const, applied: true, ...filter }],
      grain: [{ concept: 'county', status: 'bound' as const, binding: grain }],
    },
  });
  it('a value no row has gets its own reason, with the closest real values', async () => {
    const r = await nodeRunner();
    for (const f of files) await r.run(loadSql(f, join(root, `${f}.csv`), 'csv'));
    const ws = await buildWorkspace(r, files);
    const links = await linksFor(ws, r);
    const [typo, farSide] = await verdictsFor(ws, [q('typo', { binding: 'county_population_2023.STNAME', value: 'Conneticut' }), q('far', { binding: 'county_gazetteer_2020.USPS', value: 'CT' })], links, r);
    r.close();
    const nv = typo.verdict!.reasons.find((x) => x.code === 'NO_SUCH_VALUE')!;
    expect(typo.verdict!.outcome).toBe('not_answerable');
    expect(nv.fix).toContain('Connecticut');
    expect(typo.verdict!.reasons.map((x) => x.code)).not.toContain('FILTER_BREAKS_LINK');
    // the filter sits on the gazetteer, the far side of the join: its 8 old CT counties match nothing in 2023
    expect(farSide.verdict!.outcome).toBe('not_answerable');
    expect(farSide.verdict!.reasons.find((x) => x.code === 'FILTER_BREAKS_LINK')!.detail).toContain('none of them find a match');
  });
});
