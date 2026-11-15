# EHRSQL held-out set

40 questions about the MIMIC-III hospital schema from EHRSQL (see `SOURCES.md` for where they come from, the licence and how they were picked and labelled). This set has definitions only and no data, so the best possible answer for a question the schema can answer is *looks answerable, not verified*.

```bash
npx tsx scripts/ehrsql.ts   # writes RESULTS.md
```

## First run (2026-11-14, labels committed in de12356 before it)

**Verdicts: 40/40** (20 impossible, 20 possible). Reported as is. But a clean score on a first run is a reason to look harder, and the links behind it had two problems:

- **136 of 312 links were false.** Every MIMIC table has its own `ROW_ID` primary key, and two primary keys with the same name were read as a declared link. A path could go through those links, and one did: e29 got its right answer through a `ROW_ID = ROW_ID` hop. Names that every table uses for its own rows (`ROW_ID`, `pk`, `serial`, `record_id`…) no longer link anything unless a key is declared.
- **The 17 "problems" were just `DROP TABLE IF EXISTS` lines.** Setup and teardown statements are now skipped quietly.

Fixing those exposed two more:

- **A declared key reused by name for a second table.** `DIAGNOSES_ICD.ICD9_CODE` is declared to point at the diagnosis dictionary, but it was also linked to the procedure dictionary because the columns share a name. A column with a declared reference is no longer a key into some other table.
- **Detours.** On a tied path, the tie-break picked tables alphabetically. It now goes through tables the question already needs.

## After those fixes

**Verdicts: 39/40.** Links: 91. DDL problems: 0. The fixture is still 15/15, and the v1.2 held-out sets are still 35/36 and 29/30.

The one difference is e29: "the three most commonly prescribed drugs for patients who received a closed bronchial biopsy during the same hospital visit". The labeller said *looks answerable*. The tool says *partly*, because a visit can carry several procedure rows, so counting prescriptions through them can count one more than once. That's the fan-out a semantic layer would refuse outright. I think the tool is right here, and I've left the label as written.

## What this set does and doesn't show

- **Impossible questions (20/20).** The verdict follows the reading: once the reading marks "address" as not held, *not answerable* is automatic. The harder part is the draft noticing it's missing. The drafted reading got the measure right with no edits on **17/40**. When the measure isn't in the schema, the draft said so **13 of 20** times.
- **Possible questions (19/20).** These do test the engine: the path through declared keys across up to five tables, and fan-out.
- **No data.** Match rates, broken keys and duplicate "unique" keys can't show up here at all.
