# 0004. Move into the data-tools monorepo after Join Receipt v1 merges

**Date:** 2026-11-09 · **Status:** proposed, needs Joel's call

## Context
ADR 0003 kept this tool standalone while a parallel session built Join Receipt in `data-tools/`. That build now exists: `@data-tools/core` (profiling, format classes, join candidates, scoring, receipts, a closed AI grammar), `@data-tools/core-node`, and the Join Receipt web app, with 41 labelled join pairs. Both cores profile columns and look for keys, so every week apart is more to reconcile.

A read-only comparison of the two cores (2026-11-09) found:

| | Join Receipt core | This repo's core |
|---|---|---|
| SQL interface | `Db.query / registerFile / resolve` | `QueryRunner.all / run` (a thin adapter fits) |
| Loading | `read_csv_auto`, types inferred | `all_varchar`, so codes keep their leading zeros |
| Profiling | 200-value samples, 20 semantic classes (FIPS, ZIP, ISO, currency), table grain | full-column SQL, structural classes (uuid, phone, decimal, fixed-width digits) |
| Join evidence | distinct containment both ways; row-level match only after a join is chosen | row-level match share **per direction**, empty keys excluded, unmatched rows named |
| Key repair | lpad, trim/lower, crosswalks, date_trunc | strip-zeros and lower/trim checks; **derived composite keys** (STATE + COUNTY = GEOID) |
| DDL | none | Postgres/ANSI, Snowflake, BigQuery parser |
| Classes | one 0-100 heuristic score | directional link classes (key, weak, broken, entity match, same-name-different-values) |

Neither is a superset. Most of this repo's core is capability Join Receipt doesn't have yet.

## Proposal
After Join Receipt v1 merges to `data-tools` main:

1. Add to `@data-tools/core`: `ddl.ts` + `schema.ts`, directional link classes and thresholds, row-level match share per direction (empty keys excluded), derived composite keys, and the structural format classes the core lacks.
2. Replace here: `runner.ts` with the `Db` adapter, the loader with core's (adding an all-text option so leading zeros survive), profile types with core's.
3. Move this repo to `packages/answerability-check` with its mapping, draft, verdict, report, web and CLI, and run the CLI through `tsx` (core ships `.ts` sources, not a build).
4. Keep both fixtures and both accuracy scripts in CI.

Rough size: one focused session. About 20 files move, 6 merge into core, plus aligning TypeScript 7 / Vite 8 / Vitest 5 / DuckDB node 2.0 (this repo pins TS 5.9 / Vite 7 / Vitest 3 / DuckDB 1.4).

## The other option
Keep them apart for good and share nothing. Cheaper today, but two tools in one family would answer "do these tables join?" differently, which is the exact problem both tools exist to expose.

## Risks
- The loader difference changes this repo's accuracy numbers unless the all-text option lands first.
- Version alignment touches every test; do it as its own commit.
- It touches the Join Receipt session's files, so it waits until that work has merged and nobody else is in that repo.
