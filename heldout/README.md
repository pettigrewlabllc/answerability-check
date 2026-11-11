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
