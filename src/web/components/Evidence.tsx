import { useState } from 'react';
import { sideLabel, type DirectedClass, type Link } from '../../core/links';
import type { Hop } from '../../core/verdict';
import { copy } from '../copy';
import { CLASS_COLOR } from './Graph';

const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;

function Direction({ from, to, d, rows, matchedN, examples }: { from: string; to: string; d: DirectedClass; rows?: number; matchedN?: number; examples?: string[] }) {
  return (
    <div className="rounded border border-line bg-card p-2.5">
      <p className="text-sm">
        <span className="font-mono text-xs">{from}</span> → <span className="font-mono text-xs">{to}</span>{' '}
        <span className="ml-1 rounded px-1.5 py-0.5 text-xs text-paper" style={{ background: CLASS_COLOR[d.cls] }}>
          {copy.legend[d.cls] ?? d.cls}
        </span>
      </p>
      {d.matched !== undefined && rows !== undefined && matchedN !== undefined && <p className="mt-1 text-sm">{copy.matchedRows(matchedN, rows, pct(d.matched), from)}</p>}
      <p className="mt-1 text-xs text-muted">{d.why}</p>
      {examples && examples.length > 0 && (
        <>
          <p className="mt-2 text-xs text-muted">{copy.unmatchedExamples}</p>
          <ul className="mt-1 space-y-0.5 font-mono text-xs">
            {examples.map((e) => (
              <li key={e} className="break-all">
                {e}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function Evidence({ link, hop, onClose }: { link: Link; hop?: Hop; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const d = link.data;
  return (
    <section className="rounded-md border border-line bg-paper p-3" aria-label={copy.evidenceHeading}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {copy.evidenceHeading} · {link.id}
          <span className="mt-0.5 block break-all font-mono text-xs font-normal text-muted">
            {sideLabel(link.a)} = {sideLabel(link.b)}
          </span>
        </h3>
        <button type="button" className="text-xs text-muted underline" onClick={onClose}>
          {copy.evidenceClose}
        </button>
      </div>
      {link.a.columns.length > 1 && <p className="mt-1 text-xs text-muted">{copy.derivedKey(link.a.columns.join(' + '))}</p>}
      {hop && hop.matched !== undefined && (
        <p className="mt-2 rounded border-l-4 bg-card p-2 text-sm" style={{ borderColor: CLASS_COLOR[hop.cls === 'none' ? 'broken' : hop.cls] }}>
          {copy.forThisQuestion(pct(hop.matched), !!hop.filtered, copy.legend[hop.cls === 'none' ? 'broken' : hop.cls] ?? hop.cls)}
        </p>
      )}
      {hop?.filtered && <p className="mt-2 text-xs font-medium uppercase text-muted">{copy.overallNoFilter}</p>}
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <Direction from={link.a.table} to={link.b.table} d={link.class_from_a} rows={d?.rows_a} matchedN={d?.matched_rows_a_n} examples={d?.unmatched_examples_a} />
        <Direction from={link.b.table} to={link.a.table} d={link.class_from_b} rows={d?.rows_b} matchedN={d?.matched_rows_b_n} examples={d?.unmatched_examples_b} />
      </div>
      {d?.needs_normalisation && <p className="mt-2 text-sm">{copy.normalisation[d.needs_normalisation]}</p>}
      {link.ddl && (
        <div className="mt-2 text-xs text-muted">
          <p>{copy.ddlEvidence}</p>
          <ul className="mt-1 list-inside list-disc">
            {link.ddl.declared_fk && <li>{copy.ddlFk}</li>}
            {link.ddl.a_is_key && <li>{copy.ddlKey(link.a.table)}</li>}
            {link.ddl.b_is_key && <li>{copy.ddlKey(link.b.table)}</li>}
            {link.ddl.name_match && <li>{copy.ddlNames}</li>}
          </ul>
        </div>
      )}
      {link.sql && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-muted">{copy.sqlLabel}</summary>
          <pre className="mt-1 max-h-60 overflow-auto rounded bg-card p-2 text-[11px] leading-snug">{link.sql}</pre>
          <button
            type="button"
            className="mt-1 text-xs underline"
            onClick={() => {
              void navigator.clipboard?.writeText(link.sql!).then(() => setCopied(true));
            }}
          >
            {copied ? copy.copied : copy.copySql}
          </button>
        </details>
      )}
    </section>
  );
}
