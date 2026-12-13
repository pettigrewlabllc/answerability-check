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
- *...of each Connecticut county?* Not with these tables. 0 of 9 rows match. Open it directly: `http://localhost:3083/?sample=counties&q=2`.

Same files, same join. Connecticut swapped its 8 counties for 9 planning regions in 2022, so a 2023 file and a 2020 file agree everywhere except the one state you might be asking about. Neither file is wrong. The question decides whether the join works.

The campaign finance sample is real FEC data for 2023-24: candidates, committees and the official table linking them. Most committees have no candidate at all, which is its own lesson about empty keys.

The device fleet sample (made-up data) shows the PRD's own scenario: telemetry only knows an owner email, the CRM knows organizations, and the helpdesk calls its own IDs `account_id` too. Load it as definitions only and the helpdesk join looks fine. Load the data and it matches 0 rows.

## Run it

```bash
npm install
npm run dev          # web app on http://localhost:3083
npm test             # 44 tests (core, DDL, messy files, Excel, database connections, model drafting with a fake model)
npm run test:e2e     # 16 browser tests on the production build, desktop and phone, with an accessibility check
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

Questions without a confirmed reading get a drafted one and no verdict. Edit it, set `status: confirmed`, run again. `--draft-with-model` drafts with Gemini instead (needs `GEMINI_API_KEY`).

## How well it works

Three checks, numbers in [`fixtures/ACCURACY.md`](fixtures/ACCURACY.md), [`fixtures/DRAFT-ACCURACY.md`](fixtures/DRAFT-ACCURACY.md) and [`fixtures/README.md`](fixtures/README.md).

| | Score |
|---|---|
| Verdicts on 15 test cases (6 modelled on documented public-data gaps) | 15/15 |
| A separate model with the data, never shown the rules, agrees with the expected answers | 15/15 |
| An LLM given only the table definitions | 8/15 (10/15 if "looks answerable" counts as answerable) |
| Verdicts on 5 held-out questions about real FEC files, expected answers written before the first run | 4/5 first run, 5/5 after one general fix |
| The drafted reading, right with no edits: tuning set / held out | 21/25 / 2/5 |
| **v1.2:** verdicts on 44 held-out questions about 4 public databases (Pagila, Chinook, MovieLens, NYC taxi; 66 runs, since Pagila and Chinook run with and without their schema), labels written blind before each run | batch 1: 28/30 first run · batch 2: 28/30 first run · now 64/66 |
| **v1.2:** the drafted reading on 20 questions it had never seen | 6/20 |
| **v1.2:** Pagila read straight from Postgres instead of CSV | 11/11 |

The held-out sets and their history are in [`heldout/README.md`](heldout/README.md). The two verdict misses left are the same disagreement, and it's a product call: when the breakdown is the whole point and isn't in the data ("trips per driver"), the rule says *partly* and the labeller says *not answerable*.

Three honest notes. The first fixture run scored 14/15; the miss led to a general fix, but it was found on that fixture. The held-out FEC run caught something the synthetic data never had: most committees have no candidate at all, and counting those empty keys as failed matches made a fine question look unanswerable. Empty keys now get their own note instead. And the drafted reading is a starting point, not an answer: it gets 2 of 5 held-out questions fully right, which is why nothing gets a verdict until you confirm the reading.

The LLM baseline does about as well as the tool wherever definitions are enough. Where it misses is exactly where data matters: the Connecticut break, keys that leak or break, and two systems using the same column name for different IDs. That's the point of the tool. Match rates come from SQL, and you can rerun every one: the evidence panel shows the query.

## How it decides

- **Links** between tables come from declared keys, matching names, matching formats (emails, UUIDs, fixed-width codes) and a seeded sample of overlapping values. Two adjacent fixed-width code columns can be glued into one key (`STATE` + `COUNTY` = `GEOID`).
- **Strength is directional.** 99.7% of population rows find their county area; 97.3% of area rows find their population. The verdict judges each hop from the table the question starts at.
- **Emails and names are attributes, not IDs.** A link on one is an entity-matching problem unless it's unique on the far side and nearly every row matches.
- **Same name, different values** is flagged and never used as a path.
- **Definitions alone can never say "answerable."** They can rule a question out, or show it needs entity matching. A yes needs data.

Thresholds are in `src/core/links.ts` and written into every `questions.yml`.

## Limits, measured

On an Apple-silicon laptop, in the browser:

| Input | Load and link | Notes |
|---|---|---|
| 2 files, 73 MB (2M orders, 200k customers) | 13 s | verdict in 0.1 s after that |
| 2 files, 230 MB (5.5M orders) | 32 s | the CLI does the same in about 5 s |
| 2 tables x 60 columns, 50k rows each | 3 s (CLI) | finds the one real key, no coincidental ones |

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
