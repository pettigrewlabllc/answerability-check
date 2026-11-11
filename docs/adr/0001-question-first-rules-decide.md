# 0001. Question first, rules decide

**Date:** 2026-11-09 · **Status:** accepted

## Context
Semantic layers and MDM tools assume someone already decided the definition and the matching rules. Natural-language-to-SQL tools hide their reading of the question inside generated SQL. Both let a wrong reading look like a right answer.

## Decision
Start from the question. Draft a structured reading (measure, entities, filters, grain), make the user confirm it, and only then compute a verdict. The verdict is deterministic rules over the confirmed reading plus link evidence computed in SQL. No model produces a number or a verdict; in v1 no model is involved at all (model drafting is v1.1, behind a payload panel).

## Consequences
- Verdicts are repeatable: same inputs and version give a byte-identical `questions.yml` (tested).
- A bad draft can't become a bad verdict without a person confirming it.
- The rule-based draft is a best guess from table and column names plus small-column values; it will miss. That's acceptable because it's always reviewed.
