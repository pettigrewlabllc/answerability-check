// QueryRunner on DuckDB-Wasm. Files are registered in the browser's memory; nothing is uploaded.
import * as duckdb from '@duckdb/duckdb-wasm';
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import type { QueryRunner, Row } from '../core/runner';

export interface WebEngine extends QueryRunner {
  /**
   * Hands the bytes to DuckDB's worker, which empties `data` on this side (the buffer is
   * transferred). Returns the size registered, so callers never read data.byteLength afterwards.
   */
  registerFile(name: string, data: Uint8Array): Promise<number>;
  /** Read a picked file straight from the browser's file handle, without copying it into memory first. */
  registerHandle(name: string, file: File): Promise<void>;
  dropFile(name: string): Promise<void>;
}

let enginePromise: Promise<WebEngine> | null = null;

export function getEngine(): Promise<WebEngine> {
  enginePromise ??= create();
  return enginePromise;
}

function toPlain(v: unknown): Row[string] {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  return String(v);
}

async function create(): Promise<WebEngine> {
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
    eh: { mainModule: ehWasm, mainWorker: ehWorker },
  });
  const worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  const conn = await db.connect();
  return {
    async all(sql: string) {
      const result = await conn.query(sql);
      const fields = result.schema.fields.map((f) => f.name);
      const rows: Row[] = [];
      for (const r of result.toArray()) {
        const o: Row = {};
        for (const f of fields) o[f] = toPlain((r as Record<string, unknown>)[f]);
        rows.push(o);
      }
      return rows;
    },
    async run(sql: string) {
      await conn.query(sql);
    },
    async registerFile(name: string, data: Uint8Array) {
      const size = data.byteLength;
      await db.registerFileBuffer(name, data);
      return size;
    },
    async registerHandle(name: string, file: File) {
      await db.registerFileHandle(name, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
    },
    async dropFile(name: string) {
      await db.dropFile(name);
    },
  };
}
