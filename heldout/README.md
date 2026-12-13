# Held-out public sets

Four public databases the tool was never built or tuned on. A blind labeller (Sonnet, working
outside this repo with only the data and the five outcome definitions) wrote 6 questions per
set, the reading a person would confirm, and the expected verdict. Those files were committed
(`fc42fd8`) before the tool ran on them.

| Set | What it is | Source |
|---|---|---|
| pagila | DVD rental store, 15 tables, Postgres dump with keys | github.com/devrimgunduz/pagila |
| chinook | Digital music store, 11 tables, Postgres script with keys | github.com/lerocha/chinook-database |
| movielens | 100k movie ratings (ml-latest-small) | grouplens.org; not redistributable, so fetched, never committed |
| nyc-taxi | 2.96M yellow cab trips (Jan 2024, Parquet) + zone lookup | NYC TLC trip record data |

```bash
npx tsx scripts/fetch-heldout.ts   # downloads to heldout/data/ (git-ignored)
npx tsx scripts/heldout.ts         # writes heldout/RESULTS.md
```

Pagila and Chinook run twice: CSV exports alone, and CSV plus their schema file.

## First run (2026-11-10, before any fix)

- **Verdicts: 28/30.** Both misses were the taxi trips → zones link not being found, so
  "trips by borough" and "tips on trips from JFK" read *not answerable*. Two general causes:
  1. `PULocationID` was split as `pulocation` + `id`. Names now split an acronym off the next
     word (`PU` `Location` `ID`), the way camelCase already was.
  2. A role in front of a key's name (`PU`/`DO` + `LocationID`, `parent_` + `account_id`) wasn't
     a name match, and the zone ID runs 1–265, so the row-number guard kept the value probe off
     it. Role-prefixed id names now match (ids and keys only, not codes: `billing_postal_code`
     is an address, not a key).
  After both: 30/30, and the 15-case fixture and earlier samples are unchanged.
- **Drafted reading: 4/20 right with no edits.** This is the honest number for the draft on
  questions it has never seen. See RESULTS.md for each miss.

## Drafted reading, after tuning on these sets (2026-11-10)

These 20 questions are now a tuning set: the rules below were written after reading their misses.
The clean test is `heldout/*/questions-2.yml`, a second batch the labeller wrote afterwards.

The scorer changed once: counting a table's rows is the same reading whether it names the
table, its id, or any column with kind count (the labeller bound "how many trips" to
`VendorID`). Under that scorer the first run was 6/20; after the rules below, 13/20.

General rules added (each one a pattern, not a case):
- Money words (sales, revenue, payments, make, collect, fares…) sum an amount column instead of
  counting rows, preferring a column the question names (`fares` → `fare_amount`) and totals
  over unit prices.
- "in 2022", "during January 2024", "since 2023", "before 2020" become a date range on the
  measure table's date column. "movies from 1995" doesn't: "from" a year describes the thing.
- Dates written `2021/1/1` or `3/14/2023` are dates (profiles and filters).
- "by month", "each hour of the day" are derived from a date column.
- Phrases end at more prepositions and verbs ("tip on trips" is about the tip).
- A column named with every word of the phrase wins ("billing country"); if the last word is a
  table with a label, its label wins ("film category" → `category.name`).
- A capitalised short name matches a stored value that contains it as a word, only when exactly
  one value does ("from JFK" → `JFK Airport`).
- "movies" singularises to "movie" (it was "movy").

Still missed, and why: coded values ("cash" is payment_type 2, with no lookup table), a release
year buried in a title, a multi-valued genres column, "sales rep" meaning an employee, and the
line-level amount for a question filtered at line level.

## Batch 2, first run (2026-11-10, before any change for it)

20 new questions the labeller wrote after the draft tuning, committed (`16698c9`) before the run.

- **Verdicts: 28/30.**
  - movielens q8 "average rating for each tag": the tool read *needs entity matching* (it joined
    ratings to tags on `userId`, both non-unique); the label is *partly* (through movies, where
    each movie has many tags, so ratings repeat per tag).
  - movielens q11 "average rating by user age group": the tool read *partly* (the breakdown
    isn't in the data, `GRAIN_UNAVAILABLE`); the label is *not answerable*. The definitions the
    labeller was given say a missing breakdown is *partly*, so this one is the rule, not a bug.
    Whether a question whose whole point is the breakdown should be *not answerable* is a product
    call (noted for Joel).
- **Drafted reading: 6/20.** The honest number for the draft on questions it has never seen.

## A parser bug these sets found

`questionsFromYaml` silently kept only the first five questions in a file, so every run above
skipped each set's sixth question. It now keeps them all (the web app shows five and says how
many more there were; the CLI runs them all). With the sixth questions in:

| | Verdicts | Drafted reading |
|---|---|---|
| Batch 1 (tuning set) | 35/36 | 15/24 |
| Batch 2 (clean) | 29/30 | 6/20 |

All three of the remaining verdict misses (two here, and the 2-of-6 FEC set never had one) are the
same disagreement: a question whose whole point is a breakdown the data doesn't have ("trips per
driver", "rating by age group"). The rule says *partly*; the blind labeller said *not answerable*
both times, even though its definitions said *partly*. That's a product decision, left for Joel.

## Ask instead of guessing (2026-11-14)

When the draft isn't sure about a part of the reading, the app now asks up to three multiple-choice questions instead: what to count, what to break it out by, and which column a filter means. Every option shows real sample values. An answer edits the draft, and nothing gets a verdict until it's confirmed. `npx tsx scripts/clarify-accuracy.ts` writes `CLARIFY.md`. A stand-in for the person picks the option that matches the confirmed reading if one is offered. If none is, that part stays as drafted, which counts as wrong.

| Set | Right, draft as is | Right after answering | Questions per reading | Right answer offered |
|---|---|---|---|---|
| Batch 2, the 20 unseen questions, **first measurement** | 6/20 | 15/20 | 1.5 | 24/30 |
| Batch 2, after the fixes below | 6/20 | **19/20** | 1.4 | 26/28 |
| Batch 1 (never used to build this) | 17/24 | 18/24 | 1.2 | 25/29 |
| The bundled samples (never used to build this) | 10/15 | 11/15 | 1.1 | 8/17 |

Read batch 2's 19/20 as optimistic. The design started from its 14 misses, as asked, and the fixes after the first measurement came from its last five (Pagila): the counted thing named by a verb ("gets rented"), a bare count with no "how many", date columns ranked by the tables the question names, the draft's stray "June" filter surviving a date answer, and "not in these tables" for an average nothing matches. On the two sets never looked at, it gains one reading each, and on the samples the right option was there for only 8 of 17 questions. So: a big help where the draft goes wrong in the ways batch 2 did, and a small one elsewhere so far.

(The scorer here compares dates as dates, so `2022/1/1` = `2022-01-01`. That's why batch 1's draft-as-is number is 17/24 here and 15/24 in RESULTS.md.)
## After the adversarial review (2026-12-13)

A fresh reviewer, working from the PRD and the code rather than from these notes, found that a right verdict could ride on a wrong path, and that the scorer only checked the verdict word. What changed, and what each did to these sets:

- **Plain integers that overlap by chance no longer count as keys.** Pagila had 81 "key" links, and 60 were coincidences (`address.address_id = rental.rental_id`). Now it has 25, all real. Cost: Chinook's `support_rep_id → employee_id` was only ever found by overlap, so with data alone it now reads as an attribute match (batch 1 chinook q5). With the schema it's right.
- **Two routes between the same tables are named.** "Trips start in each borough" had silently used the drop-off zone. Now it uses pickup, because the reading says pickup, and a reading that doesn't say reads *partly* with both routes listed.
- **Pagila's schema was never read.** The `pg_dump` parser stopped at the first function body, so every "data + schema" run on Pagila used data alone. It now reads 16 tables and 36 foreign keys, with the monthly partitions folded into `payment`.
- **The scorer now checks the path.** Each hop must be a real foreign key: Pagila's and Chinook's own schemas, and `keys.yml` for MovieLens and taxi. RESULTS.md also shows a flags-only model that never opens a table, so you can see how much the engine adds over the readings.

Now: batch 1 34/36 (34 with a real path; flags-only 31), batch 2 29/30 (28 with a real path; flags-only 28).
