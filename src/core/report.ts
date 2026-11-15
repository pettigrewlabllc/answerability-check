// questions.yml: questions, confirmed readings, verdicts, reasons and the evidence for every link.
// Same inputs + same version → byte-identical file (spec §7, §13.13).
import { parse, stringify } from 'yaml';
import { THRESHOLDS, sideLabel, type Link, type Thresholds } from './links.js';
import type { Mapping, Question } from './mapping.js';
import type { RelationshipCheck } from './semantic.js';
import type { Verdict } from './verdict.js';
import type { Workspace } from './workspace.js';

export const TOOL_VERSION = '0.1.0';

export interface AnalysedQuestion extends Question {
  verdict?: Verdict;
}

/** FNV-1a 64-bit, as hex. Small, deterministic and the same in Node and the browser. */
export function fingerprint(text: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

function mappingOut(m: Mapping) {
  const concept = (c: { concept: string; binding?: string; status: string; from?: string }) => ({
    concept: c.concept,
    status: c.status,
    ...(c.binding ? { binding: c.binding } : {}),
    ...(c.from ? { from: c.from } : {}),
  });
  return {
    status: m.status,
    drafted_by: m.drafted_by,
    measure: { ...concept(m.measure), kind: m.measure.kind },
    entities: m.entities.map(concept),
    filters: m.filters.map((f) => ({
      ...concept(f),
      ...(f.op ? { op: f.op } : {}),
      ...(f.value !== undefined ? { value: f.value } : {}),
      ...(f.applied !== undefined ? { applied: f.applied } : {}),
      ...(f.note ? { note: f.note } : {}),
    })),
    grain: m.grain.map(concept),
  };
}

function linkOut(l: Link) {
  const dir = (d: Link['class_from_a']) => ({
    class: d.cls,
    ...(d.matched !== undefined ? { matched_rows: d.matched } : {}),
    ...(d.fanout ? { fanout: true } : {}),
    ...(d.natural_key ? { natural_key: true } : {}),
  });
  return {
    id: l.id,
    a: sideLabel(l.a),
    b: sideLabel(l.b),
    class: l.class,
    from_a: dir(l.class_from_a),
    from_b: dir(l.class_from_b),
    why: l.why,
    ...(l.a.columns.length > 1 ? { derived: `concat(${l.a.columns.join(', ')})` } : {}),
    evidence: l.data
      ? {
          rows_a: l.data.rows_a,
          rows_b: l.data.rows_b,
          distinct_a: l.data.distinct_a,
          distinct_b: l.data.distinct_b,
          uniq_a: l.data.uniq_a,
          uniq_b: l.data.uniq_b,
          containment_a_in_b: l.data.containment_a_in_b,
          containment_b_in_a: l.data.containment_b_in_a,
          matched_rows_a: l.data.matched_rows_a,
          matched_rows_b: l.data.matched_rows_b,
          ...(l.data.needs_normalisation
            ? { needs_normalisation: l.data.needs_normalisation, normalised_matched_rows_a: l.data.normalised_matched_rows_a, normalised_matched_rows_b: l.data.normalised_matched_rows_b }
            : {}),
          unmatched_examples_a: l.data.unmatched_examples_a,
          unmatched_examples_b: l.data.unmatched_examples_b,
        }
      : { definitions_only: l.ddl },
  };
}

export function toYaml(ws: Workspace, questions: AnalysedQuestion[], links: Link[], t: Thresholds = THRESHOLDS, declared?: RelationshipCheck[]): string {
  const doc = {
    tool: 'answerability-check',
    version: TOOL_VERSION,
    thresholds: { strong: t.strong, weak: t.weak, unique: t.unique, collision: t.collision, entity_min: t.entity_min },
    inputs: {
      mode: ws.mode,
      tables: ws.schema.tables.map((tb) => ({
        name: tb.name,
        source: tb.source,
        ...(tb.rowCount !== undefined ? { rows: tb.rowCount } : {}),
        columns: tb.columns.length,
        fingerprint: fingerprint(tb.columns.map((c) => c.name).join('\n') + `\n${tb.rowCount ?? ''}`),
      })),
    },
    questions: questions.map((q) => ({
      id: q.id,
      text: q.text,
      ...(q.mapping ? { mapping: mappingOut(q.mapping) } : {}),
      ...(q.verdict
        ? {
            verdict: q.verdict.outcome,
            reasons: q.verdict.reasons.map((r) => ({ code: r.code, ...(r.link ? { link: r.link } : {}), detail: r.detail, ...(r.fix ? { fix: r.fix } : {}) })),
            path: q.verdict.path.map((h) => `${h.link}: ${h.from} -> ${h.to} (${h.cls}${h.matched !== undefined ? `, ${h.matched}` : ''}${h.filtered ? ', filtered' : ''})`),
          }
        : { verdict: null }),
    })),
    links: links.map(linkOut),
    ...(declared?.length
      ? {
          declared_relationships: declared.map((d) => ({
            entity: d.entity,
            one: `${d.one.table}.${d.one.column} (${d.one.type})`,
            many: `${d.many.table}.${d.many.column} (${d.many.type})`,
            declared: d.declared,
            status: d.status,
            ...(d.duplicateKeys !== undefined ? { duplicate_keys: d.duplicateKeys } : {}),
            ...(d.matched !== undefined ? { matched_rows: Math.round(d.matched * 10000) / 10000 } : {}),
            detail: d.detail,
          })),
        }
      : {}),
  };
  return stringify(doc, { lineWidth: 0, sortMapEntries: false });
}

/** Read questions (and confirmed readings) back from a questions.yml. */
export function questionsFromYaml(text: string): Question[] {
  const doc = parse(text) as { questions?: { id?: string; text: string; mapping?: Mapping }[] };
  // Every question in the file comes back; the app shows the first five and says so.
  return (doc?.questions ?? []).map((q, i) => ({
    id: q.id ?? `q${i + 1}`,
    text: q.text,
    mapping: q.mapping
      ? {
          status: q.mapping.status ?? 'draft',
          drafted_by: q.mapping.drafted_by ?? 'person',
          measure: q.mapping.measure,
          entities: q.mapping.entities ?? [],
          // YAML reads `value: 2` as a number; filters compare text
          filters: (q.mapping.filters ?? []).map((f) => (f.value === undefined || f.value === null ? f : { ...f, value: String(f.value) })),
          grain: q.mapping.grain ?? [],
        }
      : undefined,
  }));
}
