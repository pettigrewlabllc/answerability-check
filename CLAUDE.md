# Answerability Check

Finds out whether a set of tables can answer a business question, and what's missing, before anyone writes a query. A standalone public repo (MIT); its design history is in `docs/`.

## Commands
- `npm run dev`: web app on http://localhost:3083
- `npm test`: Vitest, core tests run on @duckdb/node-api
- `npm run accuracy`: runs the 15-case fixture, writes `fixtures/ACCURACY.md`, exits 1 below 13/15
- `npm run build`: typecheck, web build, CLI to `dist-cli/`
- `npx tsx fixtures/make-fixtures.ts` / `npx tsx scripts/make-device-fleet.ts`: regenerate fixtures / the synthetic sample (seeded)
- `npx tsx scripts/peek.ts samples/<dir> [--ddl]`: dev helper, prints every link found

## Rules
- `src/core` has no Node or browser imports. SQL goes through `QueryRunner`.
- Every user-facing string in the web app lives in `src/web/copy.ts`; reason sentences live in `src/core/verdict.ts`. Copy changes are reviewed as copy, not as code.
- `questions.yml` must stay byte-identical for the same inputs and version (tested). Every `LIMIT` needs an `ORDER BY`; samples are seeded.
- Don't tune thresholds to the fixture. If a case fails, find the general cause and record it in `fixtures/README.md`.
- Expected fixture labels are committed before the engine runs on a new case.

## Spec and reviews
`docs/specs/2026-11-09-answerability-check-v1-spec.md` (§13 overrides earlier sections), `docs/reviews/` (two Fable reviews), `docs/specs/2026-11-09-value-statements.md`.
