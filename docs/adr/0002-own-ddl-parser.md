# 0002. Parse DDL ourselves

**Date:** 2026-11-09 · **Status:** accepted

## Context
The PRD assumed DuckDB's parser could read table definitions. It can't: `json_serialize_sql` only serialises SELECT statements (checked 2026-11-09 on @duckdb/node-api 1.4). Executing foreign DDL in DuckDB fails on Snowflake and BigQuery types (`VARIANT`, `INT64`, `TIMESTAMP_NTZ`, `STRUCT<...>`).

## Decision
A small tolerant `CREATE TABLE` parser in TypeScript (`src/core/ddl.ts`): quoted identifiers in three styles, column and table constraints, composite keys, foreign keys, and a type map across Postgres/ANSI, Snowflake and BigQuery. Anything it can't read is reported per statement, never dropped silently.

## Consequences
- Same parser in the browser and the CLI, no WASM round trip.
- It's not a full SQL grammar. `ALTER TABLE ... ADD CONSTRAINT` is skipped (reported), nested types are typed `other`.
