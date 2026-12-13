# EHRSQL held-out set: sources and attribution

- **Questions:** 40 picked from the validation split of EHRSQL (`dataset/ehrsql/mimic_iii/valid.json`, 1,122 questions, 362 marked `is_impossible`).
- **Schema:** `schema.sql`, copied unchanged from the same repo (`dataset/ehrsql/mimic_iii/mimic_iii.sql`).
- **Source:** Gyubok Lee, Hyeonji Hwang, Seongsu Bae, Yeonsu Kwon, Woncheol Shin, Seongjun Yang, Minjoon Seo, Jong-Yeup Kim, Edward Choi. *EHRSQL: A Practical Text-to-SQL Benchmark for Electronic Health Records.* NeurIPS 2022 Datasets and Benchmarks. https://github.com/glee4810/EHRSQL
- **Licence:** CC BY 4.0. This folder copies the schema and 40 question texts; the gold SQL is not copied.
- **No patient data.** Only the table definitions are used. The MIMIC databases are credentialed data and are never downloaded or read here.

## How the 40 were picked

`npx tsx scripts/ehrsql-select.ts <path to valid.json>` (seeded; `selected.json` is its output; `ids.json` maps e01–e40 to EHRSQL ids).

- **20 impossible ones**, only from templates that are impossible because a table or column is missing: patient address (4), travel history (3), procedure duration (3), contact information (3), family history (2), room availability (2), imaging results (2), ICD-11 codes (1). Templates that fail for other reasons (medical advice, schedules and appointments, other departments, drug classes) are left out: no schema change would make them answerable, so they don't test this tool.
- **20 possible ones**, one per distinct set of tables in the gold query, so single-table questions and four-table joins both appear.

## How they were labelled

A blind labeller (Sonnet), working in a folder outside this repo with only `schema.sql`, the 40 shuffled questions and the outcome definitions for definitions-only mode, wrote the readings (`questions.yml`) and expected verdicts (`expected.yml`). It never saw the gold SQL, the impossible flags or this tool's rules. Both files were committed before the first run.
