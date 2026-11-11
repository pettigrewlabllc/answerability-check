// Schema model shared by the DDL parser, the data loader and the link scorer.
// Pure TypeScript: no Node or browser imports, so it can move into a shared core package.

export type NormType = 'int' | 'decimal' | 'text' | 'date' | 'timestamp' | 'bool' | 'other';

export interface ColumnRef {
  table: string;
  column: string;
}

export interface Column {
  name: string;
  type: NormType;
  rawType: string;
  pk: boolean;
  unique: boolean;
  notNull: boolean;
  references?: ColumnRef;
}

export interface Table {
  name: string;
  source: 'ddl' | 'data' | 'both';
  rowCount?: number;
  columns: Column[];
  /** Composite primary/unique keys declared in DDL (column name lists). */
  compositeKeys?: string[][];
}

export interface Schema {
  tables: Table[];
}

export function findTable(schema: Schema, name: string): Table | undefined {
  const n = name.toLowerCase();
  return schema.tables.find((t) => t.name.toLowerCase() === n);
}

export function findColumn(table: Table, name: string): Column | undefined {
  const n = name.toLowerCase();
  return table.columns.find((c) => c.name.toLowerCase() === n);
}

/** Map a raw SQL type name from any supported dialect to a normalised type. */
export function normaliseType(raw: string): NormType {
  const t = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  const base = t.replace(/\(.*$/, '').replace(/<.*$/, '').trim();
  if (/^(BIG|SMALL|TINY|BYTE|HUGE|U)?INT(EGER)?(\d+)?$/.test(base) || ['INT64', 'INT8', 'INT4', 'INT2', 'SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'UBIGINT', 'UINTEGER'].includes(base)) {
    return 'int';
  }
  if (base === 'NUMBER' || base === 'NUMERIC' || base === 'DECIMAL') {
    // NUMBER(38,0) is Snowflake's integer; NUMBER(10,2) is a decimal.
    const m = t.match(/\(\s*\d+\s*,\s*(\d+)\s*\)/);
    if (m && m[1] === '0') return 'int';
    if (base === 'NUMBER' && !t.includes('(')) return 'decimal';
    return 'decimal';
  }
  if (['FLOAT', 'FLOAT4', 'FLOAT8', 'FLOAT64', 'DOUBLE', 'DOUBLE PRECISION', 'REAL', 'BIGNUMERIC', 'BIGDECIMAL', 'MONEY'].includes(base)) {
    return 'decimal';
  }
  if (['VARCHAR', 'CHAR', 'CHARACTER', 'CHARACTER VARYING', 'TEXT', 'STRING', 'NVARCHAR', 'NCHAR', 'CITEXT', 'UUID', 'BPCHAR', 'NTEXT'].includes(base)) {
    return 'text';
  }
  if (base === 'DATE') return 'date';
  if (base.startsWith('TIMESTAMP') || base === 'DATETIME' || base === 'DATETIME2' || base === 'TIMESTAMPTZ') return 'timestamp';
  if (base === 'BOOLEAN' || base === 'BOOL' || base === 'BIT') return 'bool';
  return 'other';
}
