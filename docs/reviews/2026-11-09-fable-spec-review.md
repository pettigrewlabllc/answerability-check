# Fable review of the v1 spec (2026-11-09)

Reviewer: plan-reviewer on Fable. Verdict: **build it after the blockers.** Every finding was folded into spec §13.

| Severity | Finding | Checked by reviewer | Fix (spec §13) |
|---|---|---|---|
| blocker | Filters had no value slot, so `FILTER_BREAKS_LINK` could never fire, and the rule draft can't turn "Connecticut" into a literal | DuckDB: 9 CT rows, 0 match | 1 |
| blocker | Strip-leading-zeros before concat collides keys (`01`+`001` → `11`) | 3,144 rows → 3,050 distinct | 2 |
| should-fix | One stored class per link, but strength is directional (pop→gaz 99.7%, gaz→pop 97.3%) | both directions measured | 3 |
| should-fix | `entity_match` vs `key` precedence undefined for email; a unique, fully matching email is a natural key | reasoned | 4 |
| should-fix | Unique-side links at 5–50% fall to `none` → misleading `NO_PATH` | reasoned | 5 |
| should-fix | Verdict severity ranking never stated | read | 6 |
| should-fix | Sorted top-200 probe is biased (true 50% containment read as 92.5%) | 100k synthetic table | 7 |
| should-fix | `DROPS_ROWS` should name the regions, cap of 5 too small | DuckDB | 8 |
| should-fix | Labeller gets rule-leaking prose; repo paths load CLAUDE.md; DDL-only baseline can't say `answerable` | reasoned | 9 |
| should-fix | Over-built: model drafting, unused format classes, nested BigQuery types | traced consumers | 10 |
| nice | The real sample has a name collision: gazetteer `NAME` vs state `NAME`, 1 of 1,956 values overlap | DuckDB | 11 |
| nice | DDL fact-to-fact shared FK mislabelled as entity matching | reasoned | 12 |
| nice | Determinism risks: sniffed types in fingerprint, unordered LIMITs, Dijkstra ties | read | 13 |
| nice | "Density" is a ratio; one measure slot reads it as absent | read | 14 |

Performance: 100k-row containment ran in 10 ms in node-api; the samples are well inside the 2-minute target even at 10× in Wasm.

Not checked by the reviewer: DDL dialect coverage (now covered by `tests/ddl.test.ts`), DuckDB-Wasm loading (checked in the browser at build time), the device sample (generated after the review).
