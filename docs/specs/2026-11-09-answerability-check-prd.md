# Answerability Check: PRD

**Date:** 2026-11-09 · **Owner:** Joel · **Status:** draft (working name)
**One job:** find out whether your data can answer a business question, and what's missing, before anyone writes a query.
**Stands alone:** needs only questions plus files or table definitions (DDL). It finds links between tables with the shared core library; it doesn't run Join Receipt. Family overview: `2026-11-09-data-tools-family.md`.
**Origin:** the Semantic & MDM plane of Gemini's ArchBridge idea, which Joel brought in (source brief §3). The ingestion plane stays out.
**Home:** pettigrewlab.com/tools/answerability-check · `npx answerability-check`

## 1. PR/FAQ

Customer quotes are **illustrative**; launch copy gets its own `joel-voice` pass.

**Headline:** Ask the question first. Find out whether your data can answer it before anyone writes a query.

**Intro.** Type the business question you care about, like *how many active devices do we have across enterprise and consumer customers?* The tool checks it against the files or table definitions you give it and tells you one of three things: yes, and here's how the tables connect; only partly, and here's what's missing; or not without matching records that don't share an ID. You get an entity graph (device to account to organization) showing where the chain breaks. You can paste table definitions instead of data, so nothing sensitive has to be shared.

**The problem.** Two teams report two numbers for the same KPI, and both ran correct SQL. Usually that's because the systems underneath don't share a reliable key. The CRM knows an `organization_id`, telemetry knows a `device_guid` and an `owner_email`, and nothing links them cleanly. Semantic layers and MDM platforms are built to fix this, but they assume someone has already decided the definition and the matching rules. Most teams find out they can't answer the question after they've tried.

**The solution.** Start from the question. The tool maps the question to the entities and measures it needs, finds how the tables connect and how good each link is, and gives a verdict with its reasons. When the gap is an entity-matching problem, it says so and shows what a match would look like. Later versions compute the metric every way the tables allow, show when the answers disagree, and write dbt semantic layer YAML and a starter golden-record model.

> "Most MDM projects begin with people arguing about what a customer is. I'd rather they begin with a screen showing exactly where the chain breaks and why. The argument gets shorter."
> **Joel Pettigrew**

**What the user experiences.**
1. Uploads files or pastes table definitions (DDL), then types up to five questions in plain words.
2. Confirms how each question maps to entities, measures and grain (drafted by AI if a model is connected, or picked from a guided list).
3. For each question, sees a verdict (answerable, partly, or not without entity matching) with the tables and links behind it.
4. Sees the entity graph, with weak or missing links marked and the match rate on each link (with data) or the key evidence (with DDL only).
5. Downloads `questions.yml` with the questions, mappings and verdicts.
6. (v2) Sees the metric computed through each valid path, side by side when they disagree, picks one, and downloads dbt semantic layer YAML.

**What it enables.**

| Who | With it |
|---|---|
| Data lead (Lena) | Knows before the project starts whether the KPI is even answerable |
| Platform lead (Dana) | Checks answerability from table definitions alone, with no data leaving the building |
| Kaggle analyst (Priya) | Finds out early that the files she picked can't answer her question at county level |
| Someone hiring Joel (Sam) | Sees data modelling and MDM thinking turned into something you can click |

> *Illustrative customer quote:* "We'd budgeted a quarter for a device-count dashboard. The graph showed us in ten minutes that telemetry and the CRM had nothing in common but an email field."
> **Data lead**

**FAQ**
- **Do I have to upload data?** No. Table definitions are enough for a verdict. Data adds match rates.
- **Does it use AI?** Only if you turn it on, to draft how your question maps to tables. You confirm the mapping before any verdict. Every match rate comes from SQL.
- **Is this a semantic layer?** No. It tells you whether one can be built for your question, and (in v2) writes the starting YAML.
- **Is this MDM?** No. It shows where entities don't line up and what a match would need. Running MDM is someone else's job.

## 2. Problem

KPI disputes and stalled dashboard projects usually trace back to missing or weak links between systems, discovered late. Semantic layers and MDM tools assume the definition and matching rules already exist. Nobody checks, up front and cheaply, whether the data can answer the question.

## 3. Goals

1. A verdict per question, with reasons, in under 5 minutes from files or DDL.
2. Every link in the entity graph backed by evidence (match rate or key evidence).
3. Works with no data at all (DDL only).
4. For Joel: shows data modelling and MDM judgment in a form a hiring reader can try.

## 4. Non-goals

| Non-goal | Why |
|---|---|
| Running MDM or entity resolution at scale | Diagnosis and starter spec only |
| Natural-language querying of data | It judges answerability; it doesn't answer |
| ArchBridge's ingestion plane | Joel confirmed it stays out |
| Bundled Python / Splink | Single Node runtime |

## 5. Personas

**Lena, data lead** (primary for this tool) · **Priya, Kaggle analyst** · **Dana, platform lead** (DDL-only) · **Sam, hiring reader**.

## 6. User stories

- As a data lead, I want to know whether a KPI is answerable before the project starts, so that we don't budget for something the data can't do.
- As a platform lead, I want to check answerability from table definitions alone, so that no data leaves our environment.
- As a Kaggle analyst, I want to know whether my files can answer my question, so that I don't waste an evening.
- As any user, I want to see and fix how my question was mapped to tables before the verdict, so that a bad guess doesn't become a bad verdict.
- As any user, I want to see exactly where the chain between entities breaks, so that I know what to fix or who to ask.
- *Edge:* as a user whose question names something no table holds, I want to be told which part is missing, so that I don't get a vague "no".

## 7. Requirements

**P0 (v1)**

| ID | Requirement | Acceptance criteria |
|---|---|---|
| B1 | Inputs: up to 5 plain-language questions; files (CSV, Parquet, JSON, Excel) or pasted DDL (Postgres/ANSI, plus Snowflake/BigQuery types) | DDL-only works with no data loaded |
| B2 | Question mapping to entities, measures, filters and grain; AI-drafted if connected, else a guided picker | Mapping shown and editable before any verdict; saved to `questions.yml` |
| B3 | Link detection between tables via the core library (with data: uniqueness and containment; DDL only: declared keys, names, types) | Each link shows its evidence and confidence |
| B4 | Verdict: answerable / partly / not without entity matching, with tables, links and missing pieces | Matches on ≥ 13 of a 15-pair fixture of question/schema pairs with known answers |
| B5 | Entity graph | Weak links (below threshold) and missing links marked; clicking a link shows its evidence |
| B6 | Payload panel and AI off by default (same rule as the family) | Exact payload shown before any model call |
| B7 | Output `questions.yml` (questions, mappings, verdicts, tool version) | Re-running with the same file and version gives the same verdicts |

**P1 (v2)**
- B8 Synonym collision check: same concept under different names; same name with different value distributions.
- B9 "Two answers": compute a metric through a bounded set of variants (each route × join type × aggregate before/after fan-out, at most 6), side by side, with each difference explained by rows dropped or duplicated.
- B10 Pick a definition; emit dbt semantic layer YAML in the current spec (`semantic_model:` under `models:`), validated with `dbt parse` and `mf validate-configs` against pinned versions; definitions MetricFlow can't express (fan-out, more than two hops) labelled "SQL only".
- B11 Golden-record starter spec: AI-proposed survivorship rules the user confirms; acceptance on a planted-duplicate fixture (N known duplicates collapse to M).
- B12 Fuzzy entity links with DuckDB string similarity and blocking; Splink settings export.
- B13 CLI with warehouse adapters (stats-only push-down).

**P2**
- B14 Cube / LookML output. B15 Stewardship export of low-confidence pairs.

**Repo (P0):** README, GIF, live demo with sample questions, ADRs (question-first design, DDL-only mode), fixture accuracy in CI.

## 8. Architecture

Web (Vite + React + DuckDB-Wasm) and CLI (Node) on the shared core library. DDL parsed with DuckDB's parser where possible, a JS parser otherwise. The question mapper is the only AI step and produces a structured mapping the user confirms; verdicts are rules over that mapping and the link evidence.

## 9. Competitors

| Who | What they do | Our gap |
|---|---|---|
| dbt SL / MetricFlow, Cube, AtScale | Run a metric once it's defined | We check whether it can be defined |
| Holistics | Warns on join-path ambiguity | Within its own modelling layer, after modelling |
| Informatica, Reltio, Profisee | Full MDM | We diagnose before MDM |
| Splink, Zingg | Entity resolution engines | We show where resolution is needed |

Search demand that fits this tool (Tier 1, 2026-11-08): semantic layer 3,600/mo, dbt semantic layer 1,900, master data management 1,900, what is a semantic layer 1,300, entity resolution 720.

## 10. Success metrics

| Metric | Target | When |
|---|---|---|
| Verdict accuracy on the question fixture | ≥ 13/15 | v1 |
| Time from load to first verdict (sample) | < 2 minutes | v1 |
| Cold read of the repo section passes | Pass | Before public |
| Organic clicks from semantic layer / MDM terms | 150/mo | 6 months |

## 11. Open questions

| Question | Who | Blocking? |
|---|---|---|
| Final name | Joel + joel-voice | Before launch page |
| Sample data with a real answerability gap (public data where two sources lack a clean key) | Data | v1 |
| Which DDL dialects to support at v1 | Engineering | v1 |

## 12. Phasing

| Phase | Ships | Size |
|---|---|---|
| v1 (web) | B1–B7, repo P0 | 3–4 weeks |
| v2 | B8–B13 | 6–8 weeks, two releases |

## 13. Risks

| Risk | Mitigation |
|---|---|
| Bad question mapping leads to a bad verdict | User confirms the mapping first |
| DDL alone gives weak link evidence | Says so; labels DDL-only links as lower confidence |
| Scope creep into MDM | Non-goals; starter spec only |

## 14. Works with the others (optional)

- **Join Receipt:** if a `mapping.yml` is present, reuses approved joins instead of detecting links again.
- **PrivacyDiff:** if a `policy.yml` is present, notes when answering a question would need data categories the notice doesn't list.
