# Answerability Check: value statements

**Date:** 2026-11-09 · **Source:** `2026-11-09-answerability-check-prd.md` · **Status:** revised after Fable review (`docs/reviews/2026-11-09-fable-value-review.md`)

Format Joel asked for: *As a ___, this matters to me because I can use it to ___, where before it was impossible / hard because ___.*

## V1. Data lead (Lena), primary

As a data lead, this matters to me because I can use it to **find out in minutes whether a KPI is answerable from the systems we have, before we budget the project**, where before it was hard because the only way to know was to staff analysts on it, write the queries, and discover weeks in that telemetry and the CRM share nothing but an email field, or that two teams' "correct" SQL disagrees because the systems have no reliable key.

*Honest baseline:* a senior engineer who already knows every schema can answer this by reading DDL. The gap is that most leads don't have that person free, the answer lives in that person's head, and it isn't written down anywhere the budget conversation can point at.

## V2. Platform lead (Dana)

As a platform lead, this matters to me because I can use it to **check answerability from table definitions alone, so no rows leave our environment**, where before it was hard because every outside tool, vendor or consultant that could assess our data wanted an extract, which means a security review before anyone even knows if the question is worth asking.

## V3. Kaggle analyst (Priya)

As an analyst working from public files, this matters to me because I can use it to **learn in the first few minutes that my files can't answer my question at the grain I need** (for example, county level when one file only has state), where before it was hard because I found out after an evening of joins that produced a number that looked fine and was wrong.

## V4. Any user: see the reading before the verdict

As anyone asking a question of data, this matters to me because I can use it to **see and correct how my question was read (which entities, which measure, which grain, which filters) before any verdict**, where before it was impossible with natural-language-to-SQL tools, which hide the interpretation and hand back a number, so a wrong reading looks exactly like a right answer.

## V5. Any user: point at the exact break

As anyone stuck on a data argument, this matters to me because I can use it to **point at the exact link where the chain breaks (device → account → organization stops at account, and here is the evidence) and take that to whoever owns the system**, where before it was hard because "the data doesn't line up" was a vague complaint that turned into a meeting about what a customer is.

## V6. Edge: a question about something nobody stores

As anyone whose question names something no table holds, this matters to me because I can use it to **be told which part is missing** ("no table holds anything like 'region'"), where before it was hard because tools either guessed a column or said "no" without saying why.

## V7. Someone deciding whether to hire Joel (Sam)

As a hiring reader, this matters to me because I can use it to **click through a real answerability gap in under five minutes and see data modelling and MDM judgment working**, where before it was hard because "data modelling" and "MDM" on a resume are claims I can't test.

## What these statements commit v1 to

| Statement | v1 has to deliver |
|---|---|
| V1 | Verdict per question with reasons, in minutes, from a sample load to verdict in < 2 minutes |
| V2 | DDL-only mode that runs with no rows at all, and says its link evidence is weaker |
| V3 | Grain check: the question's grain must exist (or be derivable) on the path |
| V4 | Editable mapping shown before any verdict; no verdict without a confirmed mapping |
| V5 | Entity graph with the break marked and evidence on click; questions.yml to share |
| V6 | Missing-concept verdict naming the concept |
| V7 | Live sample with a real gap, readable in five minutes |

## Revised after Fable review (these are the ones the spec builds to)

Fable: the value lines up on a narrower core than the PRD headline. **Given a question and a sample of each system, show the join path the question needs and the measured strength of every link, deterministically, in a file you can hand to someone.** DDL-only is triage, not the product.

| # | Revised statement | Change |
|---|---|---|
| V1 | As a data lead, I can find out, from a sample of each system or its DDL, whether the KPI's path exists and how strong each link is, before we budget the project, where before that lived in one engineer's head and wasn't written down anywhere the budget conversation could point at. | Dropped the "two teams disagree" clause (v2) |
| V2 | As a platform lead, I can rule a question out, or find the entity match it would need, from DDL alone and the same way every time, where before I got either an ERD with no question attached or an LLM's guess I couldn't rerun. | DDL can say *no* and *needs matching*, never a verified *yes* |
| V3 | As an analyst, I can learn before I join anything that my files can't give me the grain I asked for, where before nobody ran the check until the number came out wrong. | Grain is now a verdict reason |
| V4 | As anyone asking a question, I can see the reading as a structured mapping, not SQL, and no verdict appears until I confirm it, where before the reading was buried in generated SQL I had to read to audit. | Not "impossible" |
| V5 | As anyone stuck on a data argument, I can point at the exact link where the chain breaks, with its match rate, and hand over a file that carries that evidence, where before "the data doesn't line up" was a complaint without a number. | Evidence goes in questions.yml |
| V6 | As anyone whose question names something no table holds, I'm told which part is missing, and whether it's absent or derivable from something I could add, where before I got a guess or a bare "no". | Absent vs derivable; no "anything like" without AI |
| V7 | As a hiring reader, I can click through a real public-data gap (Connecticut's 2022 county change breaking a Census join) in under five minutes and see data modelling and key-reasoning judgment, where before those were resume claims. | Real data; "key reasoning", not "MDM" |
