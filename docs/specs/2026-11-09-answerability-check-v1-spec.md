# Answerability Check v1: build spec

**Date:** 2026-11-09 · **Owner:** Joel · **Status:** draft for Fable review
**Builds to:** the revised value statements in `2026-11-09-value-statements.md` (V1–V7, after Fable's review).
**PRD:** `2026-11-09-answerability-check-prd.md` (B1–B7, plus half of B8 pulled forward).

## 0. The one thing v1 must prove

Given up to five questions and either a sample of each system (files) or its table definitions (DDL), the tool shows the join path each question needs and the **measured** strength of every link on it, gives a verdict with coded reasons, and writes all of it, evidence included, into `questions.yml`, the same way every time.

The thing an LLM reading DDL cannot do, and so the thing v1 leads with: **match rates computed in SQL** (including after the obvious normalisations), and **"same name, different values"** detection.

## 1. Scope

### In v1
| ID | What | Notes |
|---|---|---|
| B1 | Inputs: up to 5 questions; CSV, Parquet, JSON/NDJSON files **or** pasted DDL (Postgres/ANSI plus Snowflake/BigQuery type names), or both | Excel moves to v1.1 (see §11) |
| B2 | Mapping per question: entities, one measure, filters, grain. Drafted by rules (always) or by a model (optional); edited and **confirmed** by the user before any verdict | |
| B3 | Link detection: declared keys, name/type evidence (DDL), uniqueness and containment, raw and normalised (data) | §4 |
| B4 | Verdict per question, five outcomes with coded reasons | §5 |
| B5 | Entity graph, links coloured by strength, the question's path highlighted, click a link for evidence | |
| B6 | Model use off by default; payload panel shows the exact request before anything is sent | §6 |
| B7 | `questions.yml`: questions, confirmed mappings, verdicts, reasons, **per-link evidence**, thresholds, tool version | Deterministic §7 |
| B8a | "Same name, different values": two columns whose names match but whose values barely overlap are flagged as a name collision and never used as a link | Pulled from v2 |
| CLI | `answerability-check` (Node) reads files/DDL + `questions.yml`, writes verdicts | Same core as web |
| Fixture | 15 question/schema pairs, with accuracy and an LLM-with-DDL baseline published | §9 |

### Not in v1
Two-answers metric comparison (B9), dbt YAML (B10), golden-record spec (B11), fuzzy matching (B12), warehouse adapters (B13), Join Receipt `mapping.yml` handoff, PrivacyDiff handoff, Excel. Public page on pettigrewlab.com and `npx` publishing: later, after Joel reviews.

## 2. Repo and stack

Standalone repo `answerability-check/` for now. The data-tools monorepo (`data-tools/`) is being set up by a parallel Join Receipt session; building inside it at the same time would collide on the shared core. Everything shared lives under `src/core/` with no web or Node imports, so it lifts into `data-tools/packages/core` later (ADR 0003).

- **Web:** Vite + React 19 + Tailwind 4, DuckDB-Wasm (pinned). Dev port **3083** (free in the workspace port table; add it there).
- **CLI:** Node ≥ 22, `@duckdb/node-api` (pinned).
- **Core (pure TS):** DDL parser, schema model, link scoring, mapping, verdict engine, YAML writer. Takes a `QueryRunner` interface (`all(sql): Promise<Row[]>`) so web and CLI share every line of SQL.
- **Tests:** Vitest. Core unit tests run against `@duckdb/node-api`.

## 3. Schema model and DDL parser

`Table { name, source: 'ddl'|'data'|'both', rowCount?, columns: Column[] }`
`Column { name, type (normalised: int|decimal|text|date|timestamp|bool|other), rawType, pk, unique, notNull, references?: {table, column} }`

**DDL parser (own, in TS; ADR 0002).** DuckDB's `json_serialize_sql` only serialises SELECT (checked 2026-11-09), and executing foreign DDL in DuckDB fails on Snowflake/BigQuery types. The parser handles:
- `CREATE [OR REPLACE] [TEMP|TRANSIENT] TABLE [IF NOT EXISTS] [db.][schema.]name (...)`; quoted identifiers (`"x"`, `` `x` ``, `[x]`); comments (`--`, `/* */`).
- Column lines: name, type with params (`NUMBER(38,0)`, `VARCHAR(255)`, `ARRAY<STRING>`, `STRUCT<...>`), `PRIMARY KEY`, `UNIQUE`, `NOT NULL`, `REFERENCES t(c)`, `DEFAULT ...`, `COLLATE`, `COMMENT '...'` skipped.
- Table constraints: `PRIMARY KEY (a[, b])`, `UNIQUE (...)`, `[CONSTRAINT x] FOREIGN KEY (a) REFERENCES t(b)`. Composite keys are recorded; v1 links use single columns plus the derived composite in §4.3.
- Type mapping covers Postgres, ANSI, Snowflake (`NUMBER`, `VARIANT`, `TIMESTAMP_NTZ/LTZ/TZ`, `STRING`), BigQuery (`INT64`, `FLOAT64`, `NUMERIC`, `BIGNUMERIC`, `STRING`, `BYTES`, `DATETIME`).
- Anything it can't parse is reported per statement ("statement 3: couldn't read column line `...`") and skipped, never silently dropped.

**Files.** Loaded into DuckDB as tables named from the file name (sanitised). CSVs load with `all_varchar=true` **and** a typed sniff; the text copy is what containment runs on, so leading zeros (`01001`) survive. Both DDL and files may describe the same table: matched by name, declared keys come from DDL, numbers from data (`source: 'both'`).

## 4. Links

A **link** is a candidate join between a column (or derived key) in table A and one in table B, with evidence and a class.

### 4.1 Candidates
Generated for every pair of tables, for column pairs where types are compatible (text↔text, int↔int, int↔text when the text column's values are all digits) and **any** of:
- declared FK between them;
- normalised names equal or one is the other plus/minus a table-name prefix (`account_id` ↔ `accounts.id`, `org_id` ↔ `organization_id` via an abbreviation list: org, acct, cust, dev, usr, prod, emp, dept, loc, addr);
- both columns share a format class (§4.4) other than `free_text`, `number`, `bool`, `date`;
- data mode only: high value overlap found by a capped containment probe (top 200 distinct values of each text column, pairs with ≥ 20% overlap become candidates). This catches keys with unrelated names.

Cap: 400 candidate pairs per schema; ties broken by name similarity then column order (deterministic).

### 4.2 Evidence
**Data mode (computed in SQL):**
- `distinct_a`, `distinct_b`, `nulls_a`, `nulls_b`, `uniq_a = distinct/non-null rows`, `uniq_b`.
- `containment_a_in_b` = share of A's distinct non-null values found in B; `containment_b_in_a`.
- The same two numbers after normalisation `lower(trim(x))` and, for digit strings, after stripping leading zeros. Normalisation that lifts containment by ≥ 0.10 is recorded as `needs_normalisation: lower_trim | strip_leading_zeros`.
- `unmatched_examples`: up to 5 distinct unmatched values from the driving side, sorted.
- `matched_rows_a`: share of A's **rows** (not distinct values) that find a partner. This is the number shown to users ("62% of devices reach an account").

**DDL mode:** `declared_fk`, `a_is_pk_or_unique`, `b_is_pk_or_unique`, `name_match`, `type_match`. No percentages.

### 4.3 Derived composite keys
If a table has two adjacent text columns of fixed widths w1 and w2 that are each all digits (e.g. `STATE` 2, `COUNTY` 3), and another table has a text column of fixed width w1+w2, all digits, the concatenation `a||b` is a candidate key. Generic, not FIPS-specific; it's what the Census sample needs. Marked `derived: concat(STATE, COUNTY)` in evidence.

### 4.4 Format classes (data mode, on up to 1,000 distinct values)
`email`, `uuid`, `digits_fixed(n)`, `digits`, `iso2`, `iso3`, `us_state_abbr`, `phone`, `url`, `date`, `free_text` (≥ 30% contain a space), `number`, `bool`. In DDL mode a class is guessed from the name only (`email`, `*_uuid`/`guid` → `uuid`, `phone`).

### 4.5 Classes and thresholds
| Class | Data mode rule | DDL mode rule | Used for a path? |
|---|---|---|---|
| `key` (strong) | one side `uniq ≥ 0.98` **and** `matched_rows` of the other side ≥ `strong` (0.95) | — (DDL can't verify) | yes |
| `declared` | — | declared FK, or name match to a PK/unique column | yes, but verdict capped at *answerable_unverified* |
| `weak` | one side `uniq ≥ 0.98` and `0.50 ≤ matched_rows < 0.95` | — | yes, verdict ≤ *partly* |
| `entity_match` | link column's format class is an identifying attribute (`email`, `phone`, `free_text` names), or neither side is unique (`uniq < 0.98` on both) with containment ≥ 0.20 | name-only match on an attribute-like column (`email`, `phone`, `*_name`), or neither side PK/unique | only as a bridge; verdict *needs_entity_matching* |
| `name_collision` (B8a) | names match (§4.1) **but** containment both ways < 0.05 | — | never; shown greyed with "same name, different values" |
| `none` | everything else | — | no |

Thresholds live in one object (`strong 0.95`, `weak 0.50`, `unique 0.98`, `collision 0.05`, `entity_min 0.20`) and are written into `questions.yml`.

Among multiple links between the same two tables, the best class wins (key > declared > weak > entity_match), then higher `matched_rows`, then name order.

## 5. Mapping and verdict

### 5.1 Mapping (one per question, the user confirms it)
```yaml
measure: { kind: count_distinct | count | sum | avg | min | max, concept: devices, binding: device_telemetry.device_guid }
entities: [ { concept: device, binding: device_telemetry }, { concept: organization, binding: crm_organizations } ]
filters: [ { concept: active, binding: device_telemetry.last_seen_at, note: "seen in last 30 days" } ]
grain:   [ { concept: county, binding: county_population.CTYNAME } ]
```
Every concept has `status: bound | absent | derivable` and, when `derivable`, a `from:` note ("region: derivable from ZIP with a ZIP-to-region reference table you don't have"). A binding names a table or `table.column` that exists; the editor only offers those.

**Rule-based draft (always on, no model):** tokenise the question; match tokens (singularised, lowercased) against table and column names and a small built-in synonym list (customer → account/org/user/client; revenue → amount/price/total/revenue; device → device/machine/endpoint; region → region/territory/state/country; active → active/last_seen/status/is_active; county, state, year, month, date). Matched tokens become concepts with bindings; question nouns that match nothing and appear in the synonym list's concept set become `absent` concepts. The draft is labelled "Draft from name matching. Check it."

A question with no confirmed mapping gets no verdict, in the web UI and in the CLI.

### 5.2 Path
Required tables = the tables of every bound concept. Start at the measure's table. Find, for each other required table, the best path through the link graph, using Dijkstra with edge cost by class: `key 1`, `declared 2`, `weak 5`, `entity_match 20`, never `name_collision` / `none`; tie-break by table name. The question's path is the union.

### 5.3 Verdict
Evaluated in this order; every rule that fires adds a coded reason, the verdict is the worst outcome reached.

| Outcome | When | Reason codes |
|---|---|---|
| `not_answerable` | a required table is unreachable even through entity-match links; or the measure is `absent` | `NO_PATH(a,b)`, `MEASURE_ABSENT(concept)` |
| `needs_entity_matching` | the path uses ≥ 1 `entity_match` link | `ENTITY_MATCH(link, matched_rows?)` |
| `not_answerable` (filtered) | an equality filter with a literal value is bound to a column on the path, and with the filter applied a path link's `matched_rows` falls below `weak` | `FILTER_BREAKS_LINK(link, matched_filtered, matched_all)` |
| `partly` | any concept `absent` or `derivable` (not the measure); or the path has a `weak` link; or a grain concept is absent; or a link on the path `needs_normalisation`; or fan-out (below) | `CONCEPT_ABSENT`, `CONCEPT_DERIVABLE`, `GRAIN_UNAVAILABLE(concept)`, `WEAK_LINK(link, matched_rows)`, `NEEDS_NORMALISATION(link, kind)`, `FANOUT(link)` |
| `answerable_unverified` | otherwise, and any link on the path is `declared` (DDL mode) | `UNVERIFIED(link)` |
| `answerable` | otherwise | `PATH_OK`, plus `DROPS_ROWS(link, n)` (informational) when a `key` link leaves n > 0 driving rows unmatched |

**DDL-only can never produce `answerable`** (V2). A single-table question in DDL mode is `answerable_unverified` with reason `NO_DATA`.

**Grain (V3).** A grain concept bound to a column on a table reached from the measure's table only through a link where the grain side is the *many* side (fan-out direction, `uniq < 0.98` on the grain side) gets `FANOUT`. A grain concept the user marks `absent` gets `GRAIN_UNAVAILABLE`. A grain bound to a column at a coarser level than asked is the user's call in the mapping (they mark it absent or derivable). v1 does not infer geographic hierarchy.

**Filters.** Equality filters with a literal value (`STNAME = 'Connecticut'`, `segment = 'enterprise'`) are applied to the driving table before `matched_rows` is computed for the question's path; the unfiltered link evidence is kept alongside. Other filters (ranges, "last 30 days") are recorded, checked for a binding, and not applied in v1.

**Match-rate wording** always counts rows of the driving (measure) side: "3,135 of 3,144 county rows (99.7%) find a match; 9 don't (Capitol Planning Region, …)".

## 6. Model use (optional, B6)

- Off by default. The UI shows "Draft with a model" only after the user pastes an Anthropic API key (kept in memory only, never stored) or points at a local Ollama URL.
- Payload panel shows the exact JSON body before sending: the question, table and column **names and types only**, no values, no row counts. The user presses Send.
- The model must return JSON matching the mapping schema (closed: bindings must name existing tables/columns; anything else is rejected with the reason shown). The result lands in the editor as a draft; it still needs confirming.
- Default model `claude-haiku-5-5`. Browser call uses the `anthropic-dangerous-direct-browser-access` header (user's own key, user's own browser).
- No model output ever produces a number or a verdict.

## 7. questions.yml (B7)

```yaml
tool: answerability-check
version: 0.1.0
thresholds: { strong: 0.95, weak: 0.5, unique: 0.98, collision: 0.05, entity_min: 0.2 }
inputs:
  mode: data | ddl | both
  tables: [ { name, source, rows?, columns: N, fingerprint } ]   # fingerprint = sha256 of sorted column names+types (+ row count in data mode)
questions:
  - id: q1
    text: "..."
    mapping: { status: confirmed | draft, drafted_by: rules | model:<id> | person, measure, entities, filters, grain }
    verdict: needs_entity_matching
    reasons: [ { code: ENTITY_MATCH, link: L3, detail: "..." } ]
    path: [ L3, L1 ]
links:
  - id: L1
    a: crm_accounts.organization_id
    b: crm_organizations.organization_id
    class: key
    evidence: { matched_rows_a: 1.0, containment_a_in_b: 1.0, uniq_b: 1.0, ... }
```
Determinism: keys in a fixed order, links sorted by (a, b) and numbered after sorting, floats rounded to 4 places, no timestamps. **Same inputs + same version → byte-identical file** (tested). Reading a `questions.yml` back restores mappings (so the CLI and the web share confirmed mappings).

## 8. UI (web)

One page, four steps top to bottom, each collapsible once done:
1. **Load.** Drop files, paste DDL, or pick a sample: *US counties (real Census data)* or *Device fleet (synthetic, the PRD scenario)*. Shows each table: rows, columns, source.
2. **Ask.** Up to five questions (samples pre-fill theirs).
3. **Check the reading.** Per question: the mapping as editable rows (role, concept, binding dropdown, status). Buttons: Confirm, Draft with a model (if connected). The verdict area stays empty until Confirm.
4. **Verdict.** Per question: outcome badge, plain-language reasons, the path as a chain (`device_telemetry —email 62%→ crm_accounts —key 100%→ crm_organizations`). Below: the entity graph (SVG, tables as nodes laid out deterministically in a circle or layered by path order, edges coloured by class, the selected question's path drawn heavier). Clicking an edge opens its evidence: the numbers, unmatched examples, and the SQL that produced them (copyable, so a sceptic can rerun it).
5. **Download questions.yml.**

Also: a "What leaves your machine" line in the header ("Nothing. Files are read in your browser.") and the payload panel when a model is connected.

**Look.** Clean, restrained, readable; a placeholder look until Joel picks one (his rule: he picks visual direction). Works at 390px and 1280px.

**Copy.** Every user-facing string goes through `joel-voice` at the controller, and is listed for Joel's sign-off in the final report.

## 9. Fixture, accuracy, baseline (the toy-risk answer)

`fixtures/` holds 15 cases. Each case: `schema.sql` and/or small CSVs (generated by a seeded script, committed), `question`, `mapping` (confirmed, as a user would), `expected.verdict`, `expected.reasons` (codes), and `provenance`.

- **≥ 5 cases are modelled on independently documented public-data gaps**, each citing its source: Connecticut's 2022 county → planning region change (real Census files from `samples/`), FIPS leading zeros lost in numeric columns, county-name vs FIPS joins (St. Louis city vs county, "De Kalb" vs "DeKalb"), ISO country code vs country name (UN M49 vs ISO-3166 naming), FEC committee IDs vs candidate IDs (one candidate, many committees: fan-out).
- **≥ 1 case where names agree and values don't** (`id` in two systems with different id spaces): name matching says join, containment says no.
- **≥ 2 DDL-only cases**, at least one where the right answer is "needs entity matching" from DDL alone.
- Expected verdicts are written before the engine runs and committed in a separate commit (git history shows the order).
- **Labels checked blind:** a separate subagent that has never seen the verdict rules labels each case from the question + data description + a plain definition of the five outcomes. Agreement with the authored labels is reported; disagreements are listed, not silently fixed.
- **LLM baseline:** a separate subagent gets only the DDL (no data) and the question for each case, and returns a verdict. Results committed to `fixtures/baseline-llm-ddl.json`. `npm run accuracy` prints the tool's score, the baseline's score, and the cases where they differ with the reason. If the tool only beats the baseline on match-rate and name-collision cases, the README says so.
- Target: tool ≥ 13/15.

## 10. Acceptance (v1 is done when)

1. `npm test` green: DDL parser (Postgres, Snowflake, BigQuery samples, malformed statement reported), link classes on hand-built tables for every class including `name_collision` and derived composite, verdict rules for every reason code, YAML determinism (two runs byte-identical), YAML round-trip.
2. `npm run accuracy`: ≥ 13/15, with the baseline comparison printed.
3. `npm run build` and `npm run lint` clean.
4. Web, checked in the browser: both samples load; the US counties national density question reads `answerable` with a `DROPS_ROWS` note listing the 9 Connecticut planning regions; the Connecticut density question reads `not_answerable` with `FILTER_BREAKS_LINK`; the device sample's headline question reads `needs_entity_matching`; a DDL-only paste never shows `answerable`; page load to first verdict on a sample under 2 minutes; no console errors; 390px and 1280px screenshots.
5. CLI: `answerability-check --data samples/us-counties --questions samples/us-counties/questions.yml --out out.yml` reproduces the web's file byte for byte.
6. README (paragraph, how to run, sample screenshots, accuracy table, what v1 does not do), ADRs 0001–0003.

**The Census case, worked.** Nationally, 3,135 of 3,144 county rows (99.7%) match the 2020 Gazetteer on `STATE||COUNTY = GEOID`, which is above `strong`: the link is `key`, the density question is `answerable`, and the reason list carries `DROPS_ROWS(L1, 9)` naming the 9 Connecticut planning regions. Asked about Connecticut only, the same link matches 0 of 9 rows, and the verdict is `not_answerable` with `FILTER_BREAKS_LINK`. That pair is the demo: same files, same join, and whether it works depends on the question.

## 11. Decisions taken (ADRs)
- **0001 Question-first, rules decide.** Verdicts are deterministic rules over a confirmed mapping and SQL evidence; a model only drafts the mapping.
- **0002 Own DDL parser.** DuckDB can't serialise DDL; executing foreign DDL fails on warehouse types.
- **0003 Standalone repo for now.** Avoids colliding with the parallel Join Receipt build; `src/core` has no platform imports so it lifts into `data-tools/packages/core`.
- Excel to v1.1: DuckDB-Wasm's Excel extension isn't confirmed to load, and the SheetJS npm package is stale; not worth the risk in v1.

## 12. Open for Joel (not blocking the build)
- Final name (joel-voice pass before any launch page).
- Look of the web UI (show options, he picks).
- Whether this moves into the `data-tools` monorepo once Join Receipt's core exists.
- Publishing: GitHub repo, `npx`, pettigrewlab.com/tools page.

## 13. Changes after Fable's spec review (2026-11-09). These override §1–§12 where they differ

Full review: `docs/reviews/2026-11-09-fable-spec-review.md`.

1. **Filters carry a value.** `filters: [{concept, binding, op: '=', value: 'Connecticut', applied: true|false}]`. The rule draft matches question words and two-word phrases, case-insensitively, against the values of text columns with ≤ 1,000 distinct values, and drafts an equality filter when one matches. Samples ship `questions.yml` with confirmed mappings, loaded with the sample.
2. **Composite keys are glued on raw text first**; normalisations apply to the glued value only (stripping zeros first turns `01`+`001` into `11`).
3. **Strength is directional.** Links store matched rows both ways. The verdict judges each hop from the side it's travelling *from* (the driving side, starting at the measure's table). `questions.yml` records `class_from_a` and `class_from_b`.
4. **Identifying attributes (email, phone, names):** `entity_match`, unless the target side is unique (uniq ≥ 0.98) **and** the driving side matches ≥ `strong`, in which case `key` with informational `NATURAL_KEY(column)`. The device sample gets a `crm_contacts` table where some emails sit on two accounts, so the demo doesn't hang on a threshold.
5. **New class `broken`:** the target side is unique and the driving side matches between `entity_min` (0.20) and `weak` (0.50). Drawn on the graph; on a path it gives `not_answerable` with `LINK_BROKEN(link, rate)`, not `NO_PATH`.
6. **Severity, explicit:** `not_answerable` > `needs_entity_matching` > `partly` > `answerable_unverified` > `answerable`. Every rule runs; the verdict is the most severe outcome any rule reached.
7. **Overlap probe uses a seeded reservoir sample** (`USING SAMPLE reservoir(200 ROWS) REPEATABLE (42)`) checked against the full other column.
8. **Unmatched examples:** up to 10, each the key value plus the driving row's first text label column (`09110 · Capitol Planning Region`).
9. **Fixture labelling:** the blind labeller gets DDL and CSV heads inline plus the five outcome definitions; no repo paths, no prose descriptions. The LLM baseline is scored twice: strict, and with `answerable` ≡ `answerable_unverified` (it can't see data, so it can't verify).
10. **Cut to v1.1:** model drafting (B6 survives as the rule "nothing leaves the machine", shown in the header). Format classes in use: email, uuid, digits_fixed, digits, decimal, date, free_text, plus phone/url/bool/iso for candidate generation only.
11. **Real name collision in the sample:** `county_gazetteer_2020.NAME` vs `state_population_2023.NAME` must show as "same name, different values".
12. **DDL mode, both ends non-unique and both names match a declared key elsewhere:** `MANY_TO_MANY(link)` under `partly`, not entity matching.
13. **Determinism:** fingerprint uses column names + row count (CSV is loaded as text, so no sniffed types); every `LIMIT` has an `ORDER BY`; the reservoir sample is seeded; Dijkstra ties break on fewer entity-match hops, then total cost, then table names.
14. **Density is a ratio.** A mapping can bind extra inputs as `entities` with a column (`land area → county_gazetteer_2020.ALAND_SQMI`). The national density question ships confirmed: measure `sum(POPESTIMATE2023)`, inputs land area, grain county.
15. **Found while building (2026-11-09):** name-match candidates need a key-like column on both sides (an id/key/code token, a declared key, uuid/fixed-width-digit/email format, or an identifying attribute); measures like `POPESTIMATE2023` matched by name and produced noise. Low-cardinality categories (≤ 50 distinct, uniq < 0.05: country, plan) are never link candidates. Normalisation is recorded when it lifts matches by ≥ 2 points (10 hid the device sample's mixed-case emails, ~7% of rows).
16. **Look (2026-11-09):** Joel picked A, Terminal: the pettigrewlab.com home tone (dark ink, emerald, monospace headings), from three in-place restyles of the real Connecticut screen (`docs/looks/`).
17. **Hardening (2026-11-09, branch v1.1-hardening):** per-file loading with notes (`src/core/load.ts`); range and last-N-days filters; overlap probes batched, limited to pairs where one side could be a key or both are names, and never into row-number columns; pattern checks on an every-nth-row sample past 200k rows (counts stay exact); `ALTER TABLE ... ADD CONSTRAINT` and `CREATE UNIQUE INDEX` keys; Playwright e2e suite on the production build with an axe check.
18. **v1.2 (2026-11-10, branch v1.2-more-data):** four public databases as held-out sets with blind labels (`heldout/`). General fixes they found: acronyms split off the next word in names (`PULocationID`); a role in front of an id name is a name match (`PU`/`DO` + `LocationID`); `-ie` plurals (`movies`); slash and US dates; two non-unique id columns are **many-to-many**, not entity matching (§4.5 changed: entity matching is for attributes only); `questionsFromYaml` keeps every question (it silently dropped all after five).
19. **Drafting (v1.2):** money words sum an amount column; year and month phrases become date ranges; date parts in a breakdown are derivable; phrases end at more prepositions; a column named with every word of a phrase wins; a short capitalised name matches one stored value containing it. Opt-in Gemini drafting with checked bindings (ADR 0005).
20. **Missing pieces name a fix (v1.2):** absent concepts list the nearest columns or say a new source is needed; `NO_PATH` names the key column one table would need to carry. Written to `questions.yml` as `fix`.
21. **Inputs (v1.2):** Excel (one table per sheet, title rows skipped, dates from serials, reader loaded on demand); a saved `questions.yml` dropped in with the data restores the questions and readings; CLI `--connect` for Postgres, MySQL, SQLite and DuckDB files (full copies, partitions and views skipped, declared keys read from the catalog, password never printed).
