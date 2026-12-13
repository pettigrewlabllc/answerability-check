import { applyAnswers, type ClarifyQuestion } from '../../core/clarify';
import type { Mapping } from '../../core/mapping';
import { copy } from '../copy';

export interface Ask {
  /** the rule draft before any answer */
  base: Mapping;
  qs: ClarifyQuestion[];
  /** question index -> option index */
  chosen: Record<number, number>;
}

/** Multiple-choice questions for what the draft wasn't sure about. Each answer rewrites the reading. */
export function Clarify({ ask, onChange }: { ask: Ask; onChange: (ask: Ask, mapping: Mapping) => void }) {
  const choose = (qi: number, oi: number) => {
    const chosen = { ...ask.chosen, [qi]: oi };
    const mapping = applyAnswers(
      ask.base,
      Object.entries(chosen).map(([q, o]) => ({ q: ask.qs[Number(q)], option: o })),
    );
    onChange({ ...ask, chosen }, mapping);
  };
  return (
    <div className="mb-2 rounded-md border border-line bg-card/60 p-3">
      <p className="text-xs text-muted">{copy.clarifyIntro}</p>
      {ask.qs.map((q, qi) => (
        <fieldset key={qi} className="mt-2">
          <legend className="text-sm font-medium">{q.slot === 'measure' ? copy.clarifyMeasure : q.slot === 'grain' ? copy.clarifyGrain(q.about) : copy.clarifyFilter(q.about)}</legend>
          <div className="mt-1 space-y-1">
            {q.options.map((o, oi) => {
              const on = ask.chosen[qi] === oi || (ask.chosen[qi] === undefined && q.picked === oi);
              return (
                <label key={oi} className={`flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 text-sm ${on ? 'border-key' : 'border-line'}`}>
                  <input type="radio" name={`ask-${q.slot}-${qi}`} className="mt-1" checked={on} onChange={() => choose(qi, oi)} />
                  <span className="min-w-0">
                    <span className="break-words font-mono text-xs">{o.label}</span>
                    {o.samples.length > 0 && <span className="block break-words text-xs text-muted">{copy.clarifySamples(o.samples)}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
