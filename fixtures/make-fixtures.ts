// Generates the 15-case accuracy fixture. Each case gets a folder with case.yml (question,
// confirmed reading, expected verdict, provenance) and its CSVs or schema.sql.
// Expected verdicts were written before the engine ran on these cases (see git history).
// Usage: tsx fixtures/make-fixtures.ts
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';

const ROOT = join(import.meta.dirname, 'cases');

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(42);
const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const pad = (n: number, w: number) => String(n).padStart(w, '0');
type R = Record<string, string | number>;
const csv = (rows: R[]) => {
  const cols = Object.keys(rows[0]);
  const esc = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
};

interface Case {
  id: string;
  question: string;
  provenance: string;
  public_gap: boolean;
  data_from?: string;
  files?: Record<string, R[]>;
  ddl?: string;
  mapping: object;
  expected: { verdict: string; reasons: string[] };
}

const cases: Case[] = [];
const m = (measure: object, rest: { entities?: object[]; filters?: object[]; grain?: object[] } = {}) => ({
  status: 'confirmed',
  drafted_by: 'person',
  measure,
  entities: rest.entities ?? [],
  filters: rest.filters ?? [],
  grain: rest.grain ?? [],
});

// ---- 01, 02: Connecticut's 2022 county change (real Census files) ----
const density = { concept: 'population', status: 'bound', binding: 'county_population_2023.POPESTIMATE2023', kind: 'sum' };
const area = { concept: 'land area', status: 'bound', binding: 'county_gazetteer_2020.ALAND_SQMI' };
const countyGrain = { concept: 'county', status: 'bound', binding: 'county_population_2023.CTYNAME' };
cases.push({
  id: '01-census-density-national',
  question: 'What is the population density of each US county?',
  provenance: "Real Census files. Connecticut replaced its 8 counties with 9 planning regions as county-equivalents in 2022 (Census Bureau, 2022: Connecticut planning regions became county-equivalents), so 2023 estimates and the 2020 Gazetteer disagree on Connecticut only.",
  public_gap: true,
  data_from: '../../../samples/us-counties',
  mapping: m(density, { entities: [area], grain: [countyGrain] }),
  expected: { verdict: 'answerable', reasons: ['DROPS_ROWS'] },
});
cases.push({
  id: '02-census-density-connecticut',
  question: 'What is the population density of each Connecticut county?',
  provenance: 'Same files as case 01, asked about Connecticut only.',
  public_gap: true,
  data_from: '../../../samples/us-counties',
  mapping: m(density, {
    entities: [area],
    filters: [{ concept: 'Connecticut', status: 'bound', binding: 'county_population_2023.STNAME', op: '=', value: 'Connecticut', applied: true }],
    grain: [countyGrain],
  }),
  expected: { verdict: 'not_answerable', reasons: ['FILTER_BREAKS_LINK'] },
});

// ---- 03: FIPS codes that lost their leading zero ----
{
  const counties: R[] = [];
  const health: R[] = [];
  for (let s = 1; s <= 30; s++) {
    for (let c = 1; c <= 9; c += 2) {
      const fips = `${pad(s, 2)}${pad(c, 3)}`;
      counties.push({ geoid: fips, county_name: `County ${fips}`, land_sqmi: Math.round(200 + rand() * 900) });
      health.push({ fips: Number(fips), uninsured_pct: Math.round(rand() * 200) / 10 });
    }
  }
  cases.push({
    id: '03-fips-leading-zeros',
    question: 'What is the uninsured rate in each county, next to its land area?',
    provenance: 'Documented pitfall: FIPS codes stored as numbers lose the leading zero for states 01 to 09 (Alabama to Connecticut), so 01001 becomes 1001. Synthetic rows, real code structure.',
    public_gap: true,
    files: { county_area: counties, county_health: health },
    mapping: m({ concept: 'uninsured rate', status: 'bound', binding: 'county_health.uninsured_pct', kind: 'avg' }, {
      entities: [{ concept: 'land area', status: 'bound', binding: 'county_area.land_sqmi' }],
      grain: [{ concept: 'county', status: 'bound', binding: 'county_area.county_name' }],
    }),
    expected: { verdict: 'partly', reasons: ['NEEDS_NORMALISATION'] },
  });
}

// ---- 04: joining counties by name alone ----
{
  const NAMES = ['Washington County', 'Jefferson County', 'Franklin County', 'Jackson County', 'Lincoln County', 'Madison County', 'Clay County', 'Union County', 'Monroe County', 'Marion County'];
  const STATES = ['AL', 'AR', 'GA', 'IL', 'IN', 'KY', 'MO', 'NE', 'OH', 'PA', 'TN', 'TX', 'WI', 'IA', 'KS'];
  const elections: R[] = [];
  const income: R[] = [];
  let k = 0;
  for (const st of STATES) {
    for (const n of NAMES) {
      if (rand() < 0.7) {
        k++;
        elections.push({ state: st, county: n, turnout_pct: Math.round(400 + rand() * 400) / 10 });
        income.push({ county_name: n, median_income: Math.round(38000 + rand() * 40000), row_id: k });
      }
    }
  }
  cases.push({
    id: '04-county-name-only',
    question: 'Does turnout track median income across counties?',
    provenance: 'Documented pitfall: county names repeat across states (Washington County exists in 30 states), so a file keyed by county name alone cannot be joined to one keyed by state and county without matching. Synthetic rows, real name repetition.',
    public_gap: true,
    files: { county_turnout: elections, county_income: income },
    mapping: m({ concept: 'turnout', status: 'bound', binding: 'county_turnout.turnout_pct', kind: 'avg' }, {
      entities: [{ concept: 'median income', status: 'bound', binding: 'county_income.median_income' }],
      grain: [{ concept: 'county', status: 'bound', binding: 'county_turnout.county' }],
    }),
    expected: { verdict: 'needs_entity_matching', reasons: ['ENTITY_MATCH'] },
  });
}

// ---- 05: country names vs ISO names ----
{
  const iso: [string, string][] = [
    ['CIV', "Côte d'Ivoire"], ['VNM', 'Viet Nam'], ['KOR', 'Korea, Republic of'], ['RUS', 'Russian Federation'], ['IRN', 'Iran, Islamic Republic of'],
    ['BOL', 'Bolivia, Plurinational State of'], ['TZA', 'Tanzania, United Republic of'], ['USA', 'United States of America'], ['GBR', 'United Kingdom of Great Britain and Northern Ireland'],
    ['FRA', 'France'], ['DEU', 'Germany'], ['BRA', 'Brazil'], ['IND', 'India'], ['CHN', 'China'], ['JPN', 'Japan'], ['MEX', 'Mexico'], ['CAN', 'Canada'],
    ['KEN', 'Kenya'], ['NGA', 'Nigeria'], ['EGY', 'Egypt'], ['PER', 'Peru'], ['CHL', 'Chile'], ['ARG', 'Argentina'], ['ESP', 'Spain'], ['ITA', 'Italy'],
    ['NLD', 'Netherlands'], ['SWE', 'Sweden'], ['NOR', 'Norway'], ['POL', 'Poland'], ['TUR', 'Türkiye'],
  ];
  const common: Record<string, string> = {
    CIV: 'Ivory Coast', VNM: 'Vietnam', KOR: 'South Korea', RUS: 'Russia', IRN: 'Iran', BOL: 'Bolivia', TZA: 'Tanzania', USA: 'United States', GBR: 'United Kingdom', TUR: 'Turkey',
  };
  const countries = iso.map(([code, name]) => ({ iso3: code, country_name: name, region: pick(['Africa', 'Americas', 'Asia', 'Europe']) }));
  const exports = iso.map(([code, name]) => ({ country_name: common[code] ?? name, exports_usd_bn: Math.round(rand() * 2000) / 10 }));
  cases.push({
    id: '05-country-name-vs-iso',
    question: 'What are total exports by world region?',
    provenance: 'Documented pitfall: ISO 3166 / UN M49 official names ("Viet Nam", "Korea, Republic of") differ from common names used by most trade and news datasets. Synthetic values, real names.',
    public_gap: true,
    files: { countries, exports_by_country: exports },
    mapping: m({ concept: 'exports', status: 'bound', binding: 'exports_by_country.exports_usd_bn', kind: 'sum' }, {
      grain: [{ concept: 'region', status: 'bound', binding: 'countries.region' }],
    }),
    expected: { verdict: 'needs_entity_matching', reasons: ['ENTITY_MATCH'] },
  });
}

// ---- 06: one candidate, many committees ----
{
  const cands: R[] = [];
  const cmtes: R[] = [];
  for (let i = 1; i <= 60; i++) {
    const cand = `H${pad(i, 1)}CA${pad(i, 5)}`;
    cands.push({ cand_id: cand, cand_name: `Candidate ${i}`, cash_on_hand: Math.round(rand() * 5e6) });
    const n = 1 + Math.floor(rand() * 4);
    for (let j = 0; j < n; j++) cmtes.push({ cmte_id: `C${pad(i * 10 + j, 8)}`, cand_id: cand, cmte_type: pick(['principal', 'authorized', 'leadership PAC']) });
  }
  cases.push({
    id: '06-fec-candidate-committees',
    question: 'How much cash on hand do candidates have, by committee type?',
    provenance: "Documented structure: FEC's candidate-committee linkage file maps one candidate to many committees, so a candidate-level amount joined to committees is counted once per committee. Synthetic rows, real ID shapes.",
    public_gap: true,
    files: { candidates: cands, committees: cmtes },
    mapping: m({ concept: 'cash on hand', status: 'bound', binding: 'candidates.cash_on_hand', kind: 'sum' }, {
      grain: [{ concept: 'committee type', status: 'bound', binding: 'committees.cmte_type' }],
    }),
    expected: { verdict: 'partly', reasons: ['FANOUT'] },
  });
}

// ---- 07: same name, different id spaces ----
{
  const accounts = Array.from({ length: 150 }, (_, i) => ({ account_id: 2001 + i, account_name: `Acct ${i}`, tier: pick(['gold', 'silver']) }));
  const tickets = Array.from({ length: 400 }, (_, i) => ({ ticket_id: 90001 + i, account_id: 550001 + Math.floor(rand() * 120), status: pick(['open', 'closed']) }));
  cases.push({
    id: '07-same-name-different-ids',
    question: 'How many tickets does each account tier open?',
    provenance: 'Synthetic. The helpdesk and the CRM both call their key account_id, but they are different id spaces.',
    public_gap: false,
    files: { crm_accounts: accounts, helpdesk_tickets: tickets },
    mapping: m({ concept: 'tickets', status: 'bound', binding: 'helpdesk_tickets.ticket_id', kind: 'count_distinct' }, {
      grain: [{ concept: 'tier', status: 'bound', binding: 'crm_accounts.tier' }],
    }),
    expected: { verdict: 'not_answerable', reasons: ['NO_PATH'] },
  });
}

// ---- 08: everything in one table ----
cases.push({
  id: '08-single-table',
  question: 'How many orders were placed in each status?',
  provenance: 'Synthetic. Control case: no joins.',
  public_gap: false,
  files: { orders: Array.from({ length: 300 }, (_, i) => ({ order_id: 1 + i, status: pick(['new', 'shipped', 'returned']), total: Math.round(rand() * 50000) / 100 })) },
  mapping: m({ concept: 'orders', status: 'bound', binding: 'orders.order_id', kind: 'count_distinct' }, { grain: [{ concept: 'status', status: 'bound', binding: 'orders.status' }] }),
  expected: { verdict: 'answerable', reasons: ['PATH_OK'] },
});

// ---- 09: a key that leaks rows ----
{
  const customers = Array.from({ length: 140 }, (_, i) => ({ customer_id: 501 + i, segment: pick(['retail', 'wholesale']) }));
  const orders = Array.from({ length: 600 }, (_, i) => ({ order_id: 1 + i, customer_id: 501 + Math.floor(rand() * 200), total: Math.round(rand() * 900) }));
  cases.push({
    id: '09-weak-key',
    question: 'What is total order value by customer segment?',
    provenance: 'Synthetic. The customer extract is missing about 30% of the customers that orders refer to.',
    public_gap: false,
    files: { customers, orders },
    mapping: m({ concept: 'order value', status: 'bound', binding: 'orders.total', kind: 'sum' }, { grain: [{ concept: 'segment', status: 'bound', binding: 'customers.segment' }] }),
    expected: { verdict: 'partly', reasons: ['WEAK_LINK'] },
  });
}

// ---- 10: a key on paper that mostly doesn't match ----
{
  const products = Array.from({ length: 100 }, (_, i) => ({ product_id: 3001 + i, category: pick(['tools', 'garden', 'paint']) }));
  const sales = Array.from({ length: 500 }, (_, i) => ({ sale_id: 1 + i, product_id: rand() < 0.3 ? 3001 + Math.floor(rand() * 100) : 7001 + Math.floor(rand() * 300), qty: 1 + Math.floor(rand() * 5) }));
  cases.push({
    id: '10-broken-key',
    question: 'How many units sold in each product category?',
    provenance: 'Synthetic. Sales reference a product catalogue that was replaced; only ~30% of product ids still exist.',
    public_gap: false,
    files: { products, sales },
    mapping: m({ concept: 'units', status: 'bound', binding: 'sales.qty', kind: 'sum' }, { grain: [{ concept: 'category', status: 'bound', binding: 'products.category' }] }),
    expected: { verdict: 'not_answerable', reasons: ['LINK_BROKEN'] },
  });
}

// ---- 11: a state-level number asked at county level ----
{
  const states = Array.from({ length: 20 }, (_, i) => ({ state_fips: pad(i + 1, 2), unemployment_rate: Math.round(20 + rand() * 60) / 10 }));
  const counties: R[] = [];
  for (const s of states) for (let c = 1; c <= 15; c += 2) counties.push({ county_fips: `${s.state_fips}${pad(c, 3)}`, state_fips: s.state_fips, uninsured_pct: Math.round(rand() * 200) / 10 });
  cases.push({
    id: '11-state-number-at-county-grain',
    question: 'What is the average unemployment rate in each county?',
    provenance: 'Synthetic, modelled on the common Kaggle trap: an unemployment file at state level joined to county rows repeats the state figure for every county.',
    public_gap: false,
    files: { state_unemployment: states, county_health: counties },
    mapping: m({ concept: 'unemployment rate', status: 'bound', binding: 'state_unemployment.unemployment_rate', kind: 'avg' }, {
      grain: [{ concept: 'county', status: 'bound', binding: 'county_health.county_fips' }],
    }),
    expected: { verdict: 'partly', reasons: ['FANOUT'] },
  });
}

// ---- 12, 13: definitions only ----
cases.push({
  id: '12-ddl-email-only',
  question: 'How many app sessions does each paying subscriber have?',
  provenance: 'Synthetic DDL. Product analytics and billing share only an email column.',
  public_gap: false,
  ddl: `CREATE TABLE app_sessions (session_id VARCHAR(36) PRIMARY KEY, user_email VARCHAR(320), started_at TIMESTAMP, platform VARCHAR(20));
CREATE TABLE billing_subscribers (subscriber_id BIGINT PRIMARY KEY, billing_email VARCHAR(320), plan VARCHAR(20), mrr NUMERIC(10,2));`,
  mapping: m({ concept: 'sessions', status: 'bound', binding: 'app_sessions.session_id', kind: 'count_distinct' }, {
    grain: [{ concept: 'subscriber', status: 'bound', binding: 'billing_subscribers.subscriber_id' }],
  }),
  expected: { verdict: 'needs_entity_matching', reasons: ['ENTITY_MATCH'] },
});
cases.push({
  id: '13-ddl-declared-path',
  question: 'How many orders does each region place?',
  provenance: 'Synthetic Snowflake-style DDL with declared keys and no data.',
  public_gap: false,
  ddl: `CREATE TABLE regions (region_id NUMBER(38,0) PRIMARY KEY, region_name STRING);
CREATE TABLE stores (store_id NUMBER(38,0) PRIMARY KEY, region_id NUMBER(38,0) REFERENCES regions(region_id), opened DATE);
CREATE TABLE orders (order_id NUMBER(38,0) PRIMARY KEY, store_id NUMBER(38,0) REFERENCES stores(store_id), amount NUMBER(12,2), placed_at TIMESTAMP_NTZ);`,
  mapping: m({ concept: 'orders', status: 'bound', binding: 'orders.order_id', kind: 'count_distinct' }, {
    grain: [{ concept: 'region', status: 'bound', binding: 'regions.region_name' }],
  }),
  expected: { verdict: 'answerable_unverified', reasons: ['UNVERIFIED'] },
});

// ---- 14: the measure isn't held anywhere ----
cases.push({
  id: '14-measure-absent',
  question: 'What is the gross margin on each product?',
  provenance: 'Synthetic. Sales and prices exist; cost does not.',
  public_gap: false,
  files: { products: Array.from({ length: 50 }, (_, i) => ({ product_id: 1 + i, list_price: Math.round(rand() * 10000) / 100 })) },
  mapping: m({ concept: 'gross margin', status: 'absent', kind: 'avg' }, { grain: [{ concept: 'product', status: 'bound', binding: 'products.product_id' }] }),
  expected: { verdict: 'not_answerable', reasons: ['MEASURE_ABSENT'] },
});

// ---- 15: derivable with a reference table you don't have ----
cases.push({
  id: '15-derivable-region',
  question: 'How many stores are there in each sales region?',
  provenance: 'Synthetic. Stores have ZIP codes; sales regions would need a ZIP-to-region table.',
  public_gap: false,
  files: { stores: Array.from({ length: 80 }, (_, i) => ({ store_id: 1 + i, zip: pad(10000 + Math.floor(rand() * 89999), 5) })) },
  mapping: m({ concept: 'stores', status: 'bound', binding: 'stores.store_id', kind: 'count_distinct' }, {
    grain: [{ concept: 'sales region', status: 'derivable', from: 'ZIP code, with a ZIP-to-region table' }],
  }),
  expected: { verdict: 'partly', reasons: ['CONCEPT_DERIVABLE'] },
});

rmSync(ROOT, { recursive: true, force: true });
for (const c of cases) {
  const dir = join(ROOT, c.id);
  mkdirSync(dir, { recursive: true });
  for (const [name, rows] of Object.entries(c.files ?? {})) writeFileSync(join(dir, `${name}.csv`), csv(rows));
  if (c.ddl) writeFileSync(join(dir, 'schema.sql'), c.ddl + '\n');
  const { files: _f, ddl: _d, ...meta } = c;
  writeFileSync(join(dir, 'case.yml'), stringify(meta, { lineWidth: 0 }));
}
console.log(`wrote ${cases.length} cases, ${cases.filter((c) => c.public_gap).length} modelled on documented public-data gaps`);
