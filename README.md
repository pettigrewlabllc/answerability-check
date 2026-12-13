# Answerability Check

**Find out whether your data can actually answer the question before anyone builds the dashboard.**

You type the question. You give it your tables, or just their definitions. It tells you whether those tables can answer it, and if they can't, exactly where it breaks: which join, how many rows fall out, and which ones.

![Same two Census files. Nationally 99.7% of counties join. For Connecticut, 0 of 9 do.](docs/screens/verdict-connecticut-card.png)

*Same two Census files. Nationally, 99.7% of counties join. Ask about Connecticut and 0 of 9 do, because Connecticut replaced its counties with planning regions in 2022. A normal query runs without an error and quietly gives you nothing for the one state you asked about.*

## The problems

**You find out too late.** Someone asks for a number, a team spends weeks building it, and only then does anyone notice the tables were never going to answer it.

**Bad joins look fine.** The query runs and the totals look reasonable. Meanwhile some rows fell out, or got counted twice, and nothing on the chart tells you.

**Nobody can say where it broke.** When two numbers don't match, the meeting turns into opinions about whose system is wrong.

## What it does about them

**Checks before you build.** Ask in plain words and get a verdict up front: answerable, partly, needs records matched, or not with these tables.

**Shows exactly where it leaks.** Every join gets its match rate and the actual rows that don't match. Double counting gets flagged. Keys your schema says are unique get checked against the data, because a definition is a claim, not a check.

**Hands over evidence, not an argument.** One file with the question, how it was read, the verdict, what would fix it, and SQL anyone can rerun. The team that owns the system gets a specific fix to make.

It's for whoever has been asked to commit to a metric and wants to know it's real first: a data lead before planning, an analyst inheriting someone else's tables, a student merging two public files the night before it's due. Files are read in your browser. Nothing leaves your machine.

**Try it:** [pettigrewlab.com/tools/answerability-check/app](https://www.pettigrewlab.com/tools/answerability-check/app/?sample=counties) runs in your browser, with the Census sample loaded. Nothing you load is uploaded.

## How it works

1. **Load** CSV, Excel, Parquet or JSON files, paste `CREATE TABLE` statements (Postgres, ANSI, Snowflake and BigQuery types), or both. Files are read in your browser. Nothing leaves your machine. The CLI can also read straight from Postgres, MySQL, SQLite or a DuckDB file.
2. **Ask** up to five questions in plain words.
3. **Check the reading.** The tool drafts what each question counts, which tables it touches, what it filters on and at what level. You fix it and confirm it. No verdict until you do. Drafting with Gemini is there too, off by default, with your own key (it sends names and a few example labels, never rows).
4. **Get a verdict** with reasons and the path it took:

| Verdict | Means |
|---|---|
| Answerable | Every link on the path is a key that holds up in the data |
| Looks answerable, not verified | The definitions say the tables connect. Without data, that's a claim, not a check |
| Partly | Something's missing or leaks: a concept isn't held, a key drops rows, values need cleanup, or a join would double count |
| Not without matching records | The only way across is an attribute like an email or a name, not an ID |
| Not with these tables | The measure isn't held anywhere, nothing connects, or the link matches too few rows |

5. **Download `questions.yml`**: questions, confirmed readings, verdicts, reasons, what would fix each gap, and the evidence for every link. Same inputs, same file, every time. Drop it back in with the data later and you're where you left off.

## The demo worth clicking

Load **US counties (real Census data)**. It's the 2023 county population estimates and the 2020 Census county area file.

- *What is the population density of each US county?* Answerable. 3,135 of 3,144 counties join, and the tool names the 9 that don't.
- *...of each Connecticut county?* Not with these tables. 0 of 9 rows match. Open it directly: [pettigrewlab.com/tools/answerability-check/app/?sample=counties&q=2](https://www.pettigrewlab.com/tools/answerability-check/app/?sample=counties&q=2).

Same files, same join. Connecticut swapped its 8 counties for 9 planning regions in 2022, so a 2023 file and a 2020 file agree everywhere except the one state you might be asking about. Neither file is wrong. The question decides whether the join works.

The campaign finance sample is real FEC data for 2023-24: candidates, committees and the official table linking them. Most committees have no candidate at all, which is its own lesson about empty keys.

The device fleet sample (made-up data) shows the PRD's own scenario: telemetry only knows an owner email, the CRM knows organizations, and the helpdesk calls its own IDs `account_id` too. Load it as definitions only and the helpdesk join looks fine. Load the data and it matches 0 rows.

## Run it

```bash
npm install
npm run dev          # web app on http://localhost:3083
npm test             # 81 tests (core, DDL, messy files, Excel, database connections, model drafting with a fake model)
npm run test:e2e     # 22 browser tests on the production build, desktop and phone, with an accessibility check
npm run accuracy     # fixture accuracy, writes fixtures/ACCURACY.md
npm run build        # web build + CLI
```

CLI, same core as the web app:

```bash
node dist-cli/cli/index.js --data samples/us-counties --questions samples/us-counties/questions.yml --out result.yml
node dist-cli/cli/index.js --ddl samples/device-fleet/schema.sql --questions samples/device-fleet/questions.yml
```

Straight from a database, read-only, with its declared keys (Postgres, MySQL, SQLite, DuckDB):

```bash
node dist-cli/cli/index.js --connect "$DATABASE_URL" --questions questions.yml --out result.yml
node dist-cli/cli/index.js --connect "$DATABASE_URL" --tables orders,customers --draft-with-model --questions questions.yml
```

Tables are copied in full, never sampled: a sample of a parent table makes every child key look broken. Anything over 20 million rows is skipped with a note (`--max-rows` to change it). Postgres partitions and views are left out because they repeat rows. Pass the URL from an environment variable so the password stays out of your shell history; it's never printed.

Have dbt semantic models? Pass them in and every join they declare gets checked against the data. Is the "primary" side really one row per key, and do the foreign keys find it? Their entities also become declared keys for the verdicts. In the web app, drop the YAML in with the data.

```bash
node dist-cli/cli/index.js --data exports/ --semantic models/semantic_models.yml --questions questions.yml
```

A finding reads like this one, from the test data: *Declared many-to-one, but the one side (customers.customer_id, a primary key) has 3 duplicate keys in 23 rows. Any join through it can count rows twice.* Natural keys are allowed to repeat (one row per validity window). Entities defined with a SQL expression instead of a column are skipped, and the tool says so.

Questions without a confirmed reading get a drafted one and no verdict. Edit it, set `status: confirmed`, run again. `--draft-with-model` drafts with Gemini instead (needs `GEMINI_API_KEY`).

## How well it works

The honest summary first: the engine's edge is evidence you can check and rerun, not raw accuracy. A careful person, or a model, given the same data reaches most of the same verdicts. What they don't hand you is the match rate on every link, the rows that fall out, where those rows bunch up, and the SQL, every time, the same way.

| | Score |
|---|---|
| Verdicts on the 15-case fixture (6 modelled on documented public-data gaps) | 15/15 |
| A separate model with the same data, never shown the rules | 15/15 too |
| An LLM given only the table definitions | 8/15 (10/15 if "looks answerable" counts as answerable) |
| Verdicts on 44 held-out questions about 4 public databases (Pagila, Chinook, MovieLens, NYC taxi; 66 runs), labels written blind before each run | batch 1: 34/36 · batch 2: 29/30 |
| ...with every hop on the path a real foreign key, not just the right word | batch 1: 34/36 · batch 2: 28/30 |
| A "model" that never opens a table and only reads which parts of the reading were marked missing | batch 1: 31/36 · batch 2: 28/30 |
| The drafted reading, right with no edits, including the inputs it needs: tuning set / FEC held out / 20 unseen | 16/25 / 3/5 / 6/20 |
| Pagila read straight from Postgres instead of CSV | 11/11 |
| EHRSQL: 40 questions about a 17-table hospital schema, definitions only, 20 of them impossible because something isn't in the schema (labels written blind before the run) | 40/40 first run · 39/40 now |

Read those rows together. Most held-out verdicts follow from the reading itself, so the flags-only row comes close. The engine earns its place on the questions where the data decides: fan-out, sibling joins, two routes between the same tables, keys that leak. The path row exists because a right answer for the wrong reason isn't right. An adversarial review on 2026-12-13 found one (taxi trips counted by drop-off zone for a pickup question). The fixes are in [`heldout/README.md`](heldout/README.md). EHRSQL's first run scored 40/40 too, but 136 of its links were false (every table's own `ROW_ID` paired with every other's), and one answer was right for that wrong reason; details in [`fixtures/ehrsql/README.md`](fixtures/ehrsql/README.md).

The two verdict misses left are the same disagreement, and it's a product call: when the breakdown is the whole point and isn't in the data ("trips per driver"), the rule says *partly* and the labeller says *not answerable*.

The drafted reading is a starting point, not an answer. Density questions miss their land-area input every time, which is why the draft now lists the words of your question it didn't use ("density") before you confirm.

## How it decides

- **Links** between tables come from declared keys, matching names, matching formats (emails, UUIDs, fixed-width codes) and a seeded sample of overlapping values. Two adjacent fixed-width code columns can be glued into one key (`STATE` + `COUNTY` = `GEOID`).
- **Strength is directional.** 99.7% of population rows find their county area; 97.3% of area rows find their population. The verdict judges each hop from the table the question starts at.
- **Emails and names are attributes, not IDs.** A link on one is an entity-matching problem unless it's unique on the far side and nearly every row matches.
- **Same name, different values** is flagged and never used as a path.
- **Definitions alone can never say "answerable."** They can rule a question out, or show it needs entity matching. A yes needs data.

Thresholds are in `src/core/links.ts` and written into every `questions.yml`.

## Why not just a semantic layer?

A semantic layer like dbt's MetricFlow is the right home for a metric once everyone agrees on it. It's also strict about joins: it won't go from a primary key out to a foreign key, or between two foreign keys, because both can count a row more than once. But it decides that from the key types it's told. Say `customer_id` is the primary key of `profiles` and it believes you. This tool checks. It looks at the data and asks whether that "one" side really is unique, and how many rows on each side actually find a match. If the definitions are right, the two agree; [`tests/join-rules.test.ts`](tests/join-rules.test.ts) runs MetricFlow's allowed and refused joins side by side, from the data and from declared keys alone. Where they part ways is when the definitions are wrong: a key declared unique that has duplicates, or one that only matches half its rows. My read is to use this before you write the semantic model, and the semantic model after.

A path that crosses three or more links gets a note. It doesn't change the verdict, but every extra hop is one more place to lose or double rows.

## Limits, measured

On an Apple-silicon laptop, in the browser:

| Input | Load and link | Notes |
|---|---|---|
| 2 files, 73 MB (2M orders, 200k customers) | 13 s | verdict in 0.1 s after that |
| 2 files, 230 MB (5.5M orders) | 32 s | the CLI does the same in about 5 s |
| 2 tables x 60 columns, 50k rows each | 3 s (CLI) | finds the one real key, no coincidental ones |
| Pagila, 15 tables with integer ids | 1 s (CLI) | 25 key links, all real foreign keys (81 before plain integers stopped counting as keys on overlap alone) |

Messy files load one by one: ragged rows are padded, latin-1 is detected and converted, unreadable rows are skipped and counted, and an empty file is skipped with a reason, without stopping the others. Table definitions can declare keys inside `CREATE TABLE` or afterwards (`ALTER TABLE ... ADD CONSTRAINT`, `CREATE UNIQUE INDEX`, the way `pg_dump` writes them).

Excel workbooks load one table per sheet, skip title rows above the header, and keep dates as dates.

Filters take equals, isn't, more/less than, at least/at most, and "within the last N days" (counted back from the newest date in the column, so results don't drift).

## What v1 doesn't do

Model drafting needs your own Gemini key; there's no hosted one. Database connections are CLI only (a browser can't reach a database), and BigQuery and Snowflake aren't in yet. It doesn't compute the metric, write dbt YAML, or run entity resolution. It tells you whether those are worth starting. Decisions are in [`docs/adr/`](docs/adr), the spec and both design reviews in [`docs/`](docs).

## Layout

```
src/core/     pure TypeScript, no Node or browser imports: DDL parser, profiler, links, mapping, verdict, questions.yml
src/engine/   DuckDB on Node (CLI, tests)
src/web/      React + DuckDB-Wasm
src/cli/      the CLI
samples/      US counties (real Census data), FEC 2024 (real, held out), device fleet (synthetic, seeded)
fixtures/     15 accuracy cases, blind labels, LLM baseline
```

Census data is public domain (U.S. Census Bureau, Population Estimates Program 2023 and 2020 Gazetteer files).

## Licence and data

The code is MIT (see [`LICENSE`](LICENSE)). The sample data is public domain (U.S. Census Bureau, Federal Election Commission) or generated here. Held-out sets with other terms are downloaded by a script and never committed. Details in [`DATA.md`](DATA.md).

Made by Joel Pettigrew at [Pettigrew Lab](https://pettigrewlab.com).
