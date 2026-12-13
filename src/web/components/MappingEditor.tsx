import { FILTER_OPS, type Concept, type Filter, type FilterOp, type Mapping, type MeasureKind } from '../../core/mapping';
import { mappingProblem } from '../../core/mapping';
import type { Schema } from '../../core/schema';
import { copy } from '../copy';

type Role = 'entities' | 'filters' | 'grain';

const ABSENT = '__absent';
const DERIVABLE = '__derivable';

function bindingValue(c: Concept): string {
  if (c.status === 'absent') return ABSENT;
  if (c.status === 'derivable') return DERIVABLE;
  return c.binding ?? '';
}

function BindingSelect({ schema, value, onChange, allowTable = true }: { schema: Schema; value: string; onChange: (v: string) => void; allowTable?: boolean }) {
  return (
    <select className="min-w-0 flex-1 rounded border border-line bg-card px-2 py-1.5 text-sm" value={value} onChange={(e) => onChange(e.target.value)} aria-label={copy.binding}>
      <option value="">…</option>
      {schema.tables.map((t) => (
        <optgroup key={t.name} label={t.name}>
          {allowTable && <option value={t.name}>{t.name} (whole table)</option>}
          {t.columns.map((c) => (
            <option key={c.name} value={`${t.name}.${c.name}`}>
              {t.name}.{c.name}
            </option>
          ))}
        </optgroup>
      ))}
      <option value={ABSENT}>{copy.notHeld}</option>
      <option value={DERIVABLE}>{copy.derivable}</option>
    </select>
  );
}

function applyBinding<T extends Concept>(c: T, v: string): T {
  if (v === ABSENT) return { ...c, status: 'absent', binding: undefined };
  if (v === DERIVABLE) return { ...c, status: 'derivable', binding: undefined };
  return { ...c, status: 'bound', binding: v || undefined, from: undefined };
}

function ConceptRow<T extends Concept>({ label, c, schema, onChange, onRemove, extra }: { label: string; c: T; schema: Schema; onChange: (c: T) => void; onRemove?: () => void; extra?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-line py-2 first:border-t-0 sm:flex-row sm:items-center sm:gap-2">
      <span className="w-24 shrink-0 text-xs font-medium uppercase text-muted">{label}</span>
      <input
        className="w-full rounded border border-line bg-card px-2 py-1.5 text-sm sm:w-40"
        value={c.concept}
        aria-label={copy.concept}
        onChange={(e) => onChange({ ...c, concept: e.target.value })}
      />
      <BindingSelect schema={schema} value={bindingValue(c)} onChange={(v) => onChange(applyBinding(c, v))} />
      {extra}
      {c.status === 'derivable' && (
        <input
          className="w-full rounded border border-line bg-card px-2 py-1.5 text-sm sm:w-48"
          placeholder={copy.derivableFrom}
          value={c.from ?? ''}
          onChange={(e) => onChange({ ...c, from: e.target.value })}
        />
      )}
      {onRemove && (
        <button type="button" className="self-start text-xs text-muted underline sm:self-center" onClick={onRemove}>
          {copy.remove}
        </button>
      )}
    </div>
  );
}

export function MappingEditor({ mapping, schema, onChange, onConfirm, note }: { mapping: Mapping; schema: Schema; onChange: (m: Mapping) => void; onConfirm: () => void; note?: string }) {
  const confirmed = mapping.status === 'confirmed';
  const problem = mappingProblem(mapping, schema);
  // once the person edits the reading, the draft's note about unused words no longer describes it
  const set = (patch: Partial<Mapping>) => onChange({ ...mapping, ...patch, status: 'draft', drafted_by: 'person', unused_words: undefined });
  const setRow = (role: Role, i: number, c: Concept) => set({ [role]: mapping[role].map((x, j) => (j === i ? c : x)) } as Partial<Mapping>);
  const removeRow = (role: Role, i: number) => set({ [role]: mapping[role].filter((_, j) => j !== i) } as Partial<Mapping>);
  const addRow = (role: Role) => set({ [role]: [...mapping[role], { concept: '', status: 'bound' }] } as Partial<Mapping>);
  const labels: Record<Role, string> = { entities: copy.roleEntity, filters: copy.roleFilter, grain: copy.roleGrain };

  if (confirmed) {
    const show = (c: Concept & { value?: string }) =>
      `${c.concept}${(c as Filter).value ? ` ${(c as Filter).op === 'last_days' ? `within the last ${(c as Filter).value} days` : `${copy.ops[(c as Filter).op ?? '=']} ${(c as Filter).value}`}` : ''} (${c.status === 'bound' ? c.binding : c.status === 'absent' ? copy.notHeld.toLowerCase() : copy.derivable.toLowerCase()})`;
    const parts: [string, string][] = [
      [copy.roleMeasure, `${copy.kinds[mapping.measure.kind]} · ${show(mapping.measure)}`],
      ...(['entities', 'filters', 'grain'] as Role[]).flatMap((r) => mapping[r].map((c): [string, string] => [labels[r], show(c)])),
    ];
    return (
      <div className="flex flex-col gap-2 rounded-md border border-line bg-card/60 p-3 sm:flex-row sm:items-start">
        <dl className="min-w-0 flex-1 space-y-0.5 text-xs">
          {parts.map(([k, v], i) => (
            <div key={i} className="flex gap-2">
              <dt className="w-24 shrink-0 font-medium uppercase text-muted">{k}</dt>
              <dd className="min-w-0 break-words font-mono">{v}</dd>
            </div>
          ))}
        </dl>
        <button type="button" className="self-start rounded border border-line px-2 py-1 text-xs" onClick={() => onChange({ ...mapping, status: 'draft' })}>
          {copy.edit}
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-md border border-line bg-card/60 p-3">
      {mapping.drafted_by === 'rules' && <p className="mb-2 text-xs text-muted">{copy.draftedByRules}</p>}
      {mapping.drafted_by === 'model' && <p className="mb-2 text-xs text-muted">{copy.draftedByModel}</p>}
      {note && <p className="mb-2 text-xs text-muted">{note}</p>}
      <ConceptRow
        label={copy.roleMeasure}
        c={mapping.measure}
        schema={schema}
        onChange={(c) => set({ measure: c })}
        extra={
          <select
            className="rounded border border-line bg-card px-2 py-1.5 text-sm"
            aria-label={copy.measureKind}
            value={mapping.measure.kind}
            onChange={(e) => set({ measure: { ...mapping.measure, kind: e.target.value as MeasureKind } })}
          >
            {Object.entries(copy.kinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        }
      />
      {(['entities', 'filters', 'grain'] as Role[]).map((role) => (
        <div key={role}>
          {mapping[role].map((c, i) => (
            <ConceptRow
              key={`${role}-${i}`}
              label={labels[role]}
              c={c}
              schema={schema}
              onChange={(nc) => setRow(role, i, nc)}
              onRemove={() => removeRow(role, i)}
              extra={
                role === 'filters' ? (
                  <>
                    <select
                      className="rounded border border-line bg-card px-2 py-1.5 text-sm"
                      aria-label={copy.filterOp}
                      value={(c as Filter).op ?? '='}
                      onChange={(e) => {
                        const op = e.target.value as FilterOp;
                        const f = c as Filter;
                        setRow(role, i, { ...f, op, applied: f.value ? true : undefined } as Filter);
                      }}
                    >
                      {FILTER_OPS.map((o) => (
                        <option key={o} value={o}>
                          {copy.ops[o]}
                        </option>
                      ))}
                    </select>
                    <input
                      className="w-full rounded border border-line bg-card px-2 py-1.5 text-sm sm:w-28"
                      placeholder={(c as Filter).op === 'last_days' ? '30' : copy.filterValue}
                      aria-label={copy.filterValue}
                      inputMode={(c as Filter).op === 'last_days' ? 'numeric' : undefined}
                      value={(c as Filter).value ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        const f = c as Filter;
                        setRow(role, i, { ...f, value: v || undefined, op: f.op ?? '=', applied: v ? true : undefined } as Filter);
                      }}
                    />
                    {c.status === 'bound' && !(c as Filter).value && <span className="text-xs text-muted sm:max-w-40">{copy.filterNotApplied}</span>}
                    {(c as Filter).op === 'last_days' && (c as Filter).value && <span className="text-xs text-muted sm:max-w-44">{copy.lastDaysNote}</span>}
                  </>
                ) : undefined
              }
            />
          ))}
        </div>
      ))}
      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
        {(['entities', 'filters', 'grain'] as Role[]).map((role) => (
          <button key={role} type="button" className="rounded border border-line px-2 py-1 text-xs text-muted hover:bg-paper" onClick={() => addRow(role)}>
            + {labels[role]}
          </button>
        ))}
        <span className="flex-1" />
        {mapping.unused_words?.length ? <span className="basis-full text-xs text-weak">{copy.unusedWords(mapping.unused_words)}</span> : null}
        {problem && <span className="text-xs text-broken">{problem}</span>}
        <button
          type="button"
          disabled={!!problem}
          onClick={onConfirm}
          className="rounded bg-ink px-3 py-1.5 text-sm font-medium text-paper disabled:cursor-not-allowed disabled:opacity-40"
        >
          {copy.confirm}
        </button>
      </div>
    </div>
  );
}
