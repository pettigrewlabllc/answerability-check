# Fable review of the value statements (2026-11-09)

Reviewer: plan-reviewer on Fable. Verdict: **build it after the blockers** (B4 verdict enum, B7 link evidence, real-gap sample, LLM baseline on the fixture).

| Statement | Verdict | Key point |
|---|---|---|
| V1 Data lead | holds with a change | Drop the "two teams' SQL disagrees" clause (that's B9, v2). "In minutes" assumes extracts are to hand. |
| V2 Platform lead | **doesn't hold as written** | dbt docs, SchemaSpy, ERD tools and an LLM with pasted DDL already assess structure with zero rows. DDL can prove a firm *no* and a firm *needs matching*, never a *yes*. Forbid "answerable" in DDL-only mode. |
| V3 Kaggle analyst | holds with a change | No grain outcome in B4. Add it. |
| V4 See the reading | holds with a change | "Impossible" is wrong (NL2SQL shows SQL; Cortex Analyst / Genie show a parse). Only meaningful with a draft to correct. |
| V5 Point at the break | **holds (strongest)** | A match rate is the one thing an LLM reading DDL can't produce. B7's file must carry per-link evidence. |
| V6 Missing concept | holds with a change | "Anything like" needs synonyms; separate *absent* from *derivable*. |
| V7 Hiring reader | holds with a change | Synthetic sample = watching a planted problem get found. "MDM judgment" in v1 is one label; say "key-reasoning judgment". |

Overall core worth building: *given a question and a sample of each system, show the join path the question needs and the measured strength of every link, deterministically, in a file you can hand to someone.* DDL-only is triage, not the product.

v1 must:
- B4: add "grain not available / derivable" and "concept absent / derivable"; forbid "answerable" when evidence is DDL-only.
- B7: questions.yml carries per-link evidence and the threshold used.
- Pull "same name, different values" (half of B8) into v1: the clearest demo that SQL beats name matching.
- Resolve the real-gap sample (PRD open question #2).

Toy risk: verdicts are graph reachability over a confirmed mapping, and a self-authored 15-pair fixture measures self-consistency. Answer: (a) ≥5 fixture pairs modelled on independently documented public gaps; (b) publish an LLM-with-DDL-only baseline on the same pairs and show where data mode differs and why; (c) at least one pair where names agree and values don't. If the tool only beats the LLM on (c) and match rates, say so in the README.

Unchecked by the reviewer: the core library's key detection; whether DuckDB parses Snowflake/BigQuery DDL (it doesn't: `json_serialize_sql` only serializes SELECT, confirmed 2026-11-09); search volumes.
