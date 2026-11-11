# 0005: Drafting a reading with Gemini is opt-in, and checked

Date: 2026-11-10. Status: accepted (Joel asked for it, item 7 of the v1.2 list).

## Context

The rule-based draft gets 6 of 20 readings right on questions it has never seen (held-out
batch 2). People fix the rest at the confirm step, which works but is the slowest part of the
tool. A model reads "how much did we collect in tolls from January 10 to 20" far better than
word matching.

ADR 0001 says rules decide. That stays true: this ADR is about who *drafts* the reading, not
who decides the verdict.

## Decision

- The model only drafts. Every binding it returns is checked against the real tables; anything
  it invents is marked *not held* and named to the person. The person confirms the reading, and
  the rules compute the verdict exactly as before.
- Off by default, everywhere. The CLI needs `--draft-with-model` and `GEMINI_API_KEY`. The web
  app needs the person's own key, kept in that tab's sessionStorage only.
- What is sent: table and column names, types, row counts, key and uniqueness facts, and up to
  eight example values from short text columns (status, region, payment type). Never rows,
  never amounts, ids, emails or phones. The page says so next to the key box.
- If the model fails or returns something that isn't a reading, the rules draft it and the
  person is told.
- `drafted_by: model` is recorded in questions.yml.

## Not decided (Joel)

- A hosted key on pettigrewlab.com, so visitors don't need their own: that means a server
  function, a per-site key, a spend cap and an abuse limit. It's a deploy and a billing choice.
- Which model. The default is `gemini-2.5-flash`, set in `src/engine/gemini.ts` and overridable
  with `--model`.

## Not measured yet

No live call has run: this repo has no Gemini key, and borrowing another site's would bill the
wrong project. `scripts/heldout.ts` can score model drafts on both held-out batches once a key
exists (`GEMINI_API_KEY=… npx tsx scripts/heldout.ts --model`).
