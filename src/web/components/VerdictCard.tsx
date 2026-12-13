import type { Verdict } from '../../core/verdict';
import { copy } from '../copy';
import { CLASS_COLOR } from './Graph';

const TONE: Record<string, string> = {
  answerable: 'var(--color-key)',
  answerable_unverified: 'var(--color-declared)',
  partly: 'var(--color-weak)',
  needs_entity_matching: 'var(--color-entity)',
  not_answerable: 'var(--color-broken)',
};

export function VerdictCard({ verdict, onLink }: { verdict: Verdict; onLink: (id: string) => void }) {
  const issues = verdict.reasons.filter((r) => r.outcome !== 'info' && r.code !== 'PATH_OK');
  const notes = verdict.reasons.filter((r) => r.outcome === 'info');
  return (
    <div className="rounded-md border-l-4 bg-card p-3" style={{ borderColor: TONE[verdict.outcome] }}>
      <p className="text-lg font-semibold" style={{ color: TONE[verdict.outcome] }}>
        {copy.verdict[verdict.outcome]}
      </p>
      <p className="text-sm text-muted">{copy.verdictLine[verdict.outcome]}</p>
      {[...issues, ...notes].length > 0 && (
        <ul className="mt-2 space-y-1.5 text-sm">
          {[...issues, ...notes].map((r, i) => (
            <li key={i} className="flex gap-2">
              <span className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: r.code === 'SEGMENT_DROPS' ? 'var(--color-weak)' : r.outcome === 'info' ? 'var(--color-line)' : TONE[r.outcome] }} />
              <span className="min-w-0 break-words">
                {r.detail}
                {r.link && (
                  <button type="button" className="ml-1 text-xs text-muted underline" onClick={() => onLink(r.link!)}>
                    {r.link}
                  </button>
                )}
                {r.fix && <span className="mt-0.5 block text-key">{r.fix}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs font-medium uppercase text-muted">{copy.pathLabel}</p>
      {verdict.path.length === 0 ? (
        <p className="text-sm text-muted">{copy.singleTable}</p>
      ) : (
        <ol className="mt-1 space-y-1 font-mono text-xs">
          {verdict.path.map((h) => (
            <li key={h.link + h.from} className="flex flex-wrap items-center gap-1 break-all">
              <span>{h.from}</span>
              <button type="button" onClick={() => onLink(h.link)} className="rounded px-1.5 py-0.5 text-paper" style={{ background: CLASS_COLOR[h.cls === 'none' ? 'broken' : h.cls] }} title={copy.legend[h.cls === 'none' ? 'broken' : h.cls]}>
                {h.link}
                {h.matched !== undefined ? ` ${Math.round(h.matched * 1000) / 10}%` : ''}
              </button>
              <span>{h.to}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
