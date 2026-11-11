// QueryRunner on @duckdb/node-api, for the CLI, the tests and the accuracy script.
import { DuckDBInstance } from '@duckdb/node-api';
import type { QueryRunner, Row } from '../core/runner.js';

export async function nodeRunner(): Promise<QueryRunner & { close(): void }> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  return {
    async all(sql: string): Promise<Row[]> {
      const reader = await conn.runAndReadAll(sql);
      return reader.getRowObjectsJS().map((r) => {
        const out: Row = {};
        for (const [k, v] of Object.entries(r)) {
          out[k] = typeof v === 'bigint' ? Number(v) : (v as Row[string]);
        }
        return out;
      });
    },
    async run(sql: string): Promise<void> {
      await conn.run(sql);
    },
    close() {
      conn.closeSync();
      instance.closeSync();
    },
  };
}
