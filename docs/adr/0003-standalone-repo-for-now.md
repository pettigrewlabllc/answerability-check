# 0003. Standalone repo for now

**Date:** 2026-11-09 · **Status:** accepted, revisit when the data-tools core exists

## Context
The data-tools family plan puts four tools in one monorepo with a shared core library. On 2026-11-09 a parallel session was setting up that monorepo for Join Receipt. Building Answerability Check inside it at the same time would collide on the root package and on the core library.

## Decision
Build v1 as its own repo. Keep everything shareable in `src/core/` with no Node or browser imports, and talk to SQL only through the `QueryRunner` interface, so the core can move into `data-tools/packages/core` (or be replaced by it) without touching the web app or CLI.

## Consequences
- Some of what's in `src/core` (profiling, key detection) will overlap with Join Receipt's core. Reconciling them is a follow-up decision for Joel.
- Dev port 3083 (3066, the first pick, was already taken by a Stay on Your Side worktree that isn't in the port table).
