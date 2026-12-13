import { useCallback, useEffect, useRef, useState } from 'react';
import type { Mapping, Question } from '../core/mapping';
import { toYaml, type AnalysedQuestion } from '../core/report';
import { Evidence } from './components/Evidence';
import { Graph } from './components/Graph';
import { MappingEditor } from './components/MappingEditor';
import { Clarify, type Ask } from './components/Clarify';
import { VerdictCard } from './components/VerdictCard';
import { copy } from './copy';
import { draftAll, loadSample, loadUserInput, runVerdicts, type Loaded, type SampleId } from './session';

const MAX_Q = 5;

function Step({ n, title, help, children, done }: { n: number; title: string; help?: string; children: React.ReactNode; done?: boolean }) {
  return (
    <section className="border-t border-line py-6" aria-labelledby={`step-${n}`}>
      <h2 id={`step-${n}`} className="text-lg font-semibold">
        {title}
        {done && <span className="ml-2 text-sm font-normal text-key">✓</span>}
      </h2>
      {help && <p className="mt-1 max-w-2xl text-sm text-muted">{help}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function App() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [ddl, setDdl] = useState('');
  const [questions, setQuestions] = useState<AnalysedQuestion[]>([{ id: 'q1', text: '' }]);
  const [active, setActive] = useState(0);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  // An opt-in Gemini key for drafting. Kept in sessionStorage only, so it goes when the tab closes.
  const [geminiKey, setGeminiKeyState] = useState<string>(() => {
    try {
      return sessionStorage.getItem('ac.geminiKey') ?? '';
    } catch {
      return '';
    }
  });
  const setGeminiKey = (k: string) => {
    setGeminiKeyState(k);
    try {
      if (k) sessionStorage.setItem('ac.geminiKey', k);
      else sessionStorage.removeItem('ac.geminiKey');
    } catch {
      // storage blocked: the key lives in memory for this visit
    }
  };
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [asks, setAsks] = useState<Record<string, Ask>>({});
  const noteFor = (id: string, note: string) => setDraftNotes((n) => ({ ...n, [id]: note }));
  const [selectedLink, setSelectedLink] = useState<string | undefined>();
  const fileInput = useRef<HTMLInputElement>(null);
  const evidenceRef = useRef<HTMLDivElement>(null);

  // Only the latest action may show an error: an older one finishing late must not leave a banner
  // over a screen that loaded fine.
  const latest = useRef(0);
  const guard = useCallback(async (label: string, fn: () => Promise<void>) => {
    const me = ++latest.current;
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (me === latest.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, []);

  const recompute = async (l: Loaded, qs: Question[]) => setQuestions(await runVerdicts(l, qs));

  const [scrollToVerdicts, setScrollToVerdicts] = useState(false);
  useEffect(() => {
    if (!scrollToVerdicts) return;
    const t = setTimeout(() => {
      document.getElementById('step-4')?.scrollIntoView({ behavior: 'smooth' });
      setScrollToVerdicts(false);
    }, 120);
    return () => clearTimeout(t);
  }, [scrollToVerdicts, questions]);

  const pickSample = (id: SampleId, q = 0) =>
    guard(copy.loading, async () => {
      const { loaded: l, questions: qs } = await loadSample(id, (f, i, n) => setBusy(copy.loadingFile(f, i, n)));
      setBusy(copy.working);
      setLoaded(l);
      setSelectedLink(undefined);
      setActive(q);
      await recompute(l, qs);
      // A sample comes with its verdicts, so take the reader straight to them.
      setScrollToVerdicts(true);
    });

  const loadOwn = () =>
    guard(copy.loading, async () => {
      const l = await loadUserInput(files, ddl, (f, i, n) => setBusy(copy.loadingFile(f, i, n)));
      setBusy(copy.working);
      if (!l.ws.schema.tables.length) {
        setLoaded(null);
        throw new Error([copy.nothingLoaded, ...l.files.filter((f) => !f.ok).map((f) => copy.fileSkipped(f.file, f.error ?? ''))].join(' '));
      }
      setLoaded(l);
      setSelectedLink(undefined);
      if (l.saved?.length) {
        // A saved questions.yml: its questions and readings come back, verdicts rerun on this data.
        setSavedNote(l.saved.length > MAX_Q ? copy.savedTooMany(l.saved.length, MAX_Q) : null);
        const qs = l.saved.slice(0, MAX_Q).map((q, i) => ({ ...q, id: q.id || `q${i + 1}` }));
        await recompute(l, await draftAll(l, qs));
        setActive(0);
        setScrollToVerdicts(true);
      } else {
        setSavedNote(null);
        setQuestions((qs) => qs.map((q) => ({ id: q.id, text: q.text })));
      }
    });

  const draft = () =>
    guard(copy.draft, async () => {
      if (!loaded) return;
      const qs = questions.filter((q) => q.text.trim()).map((q) => ({ id: q.id, text: q.text.trim(), mapping: q.mapping }));
      setDraftNotes({});
      const found: Record<string, Ask> = {};
      const drafted = await draftAll(loaded, qs, geminiKey.trim() || undefined, noteFor, (id, cq) => {
        found[id] = { base: undefined as never, qs: cq, chosen: {} };
      });
      for (const d of drafted) if (found[d.id] && d.mapping) found[d.id].base = d.mapping;
      setAsks((a) => ({ ...a, ...found }));
      await recompute(loaded, drafted);
    });

  const editMapping = (i: number, m: Mapping) => setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, mapping: m, verdict: undefined } : q)));

  const confirm = (i: number) =>
    guard(copy.confirm, async () => {
      if (!loaded) return;
      const qs = questions.map((q, j) => (j === i && q.mapping ? { ...q, mapping: { ...q.mapping, status: 'confirmed' as const } } : q));
      await recompute(loaded, qs);
      setActive(i);
    });

  const showLink = (id: string) => {
    setSelectedLink(id);
    requestAnimationFrame(() => evidenceRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };

  const download = () => {
    if (!loaded) return;
    const blob = new Blob([toYaml(loaded.ws, questions, loaded.links, undefined, loaded.declared)], { type: 'text/yaml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'questions.yml';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // ?sample=counties&q=2 opens a sample straight to a question's verdict (for links and screenshots).
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const sample = p.get('sample') as SampleId | null;
    if (!sample || !['counties', 'fec', 'devices', 'devices-ddl'].includes(sample)) return;
    const q = Math.max(0, Math.min(MAX_Q - 1, Number(p.get('q') ?? 1) - 1));
    void pickSample(sample, q);
    // run once on load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeQ = questions[active];
  const link = loaded?.links.find((l) => l.id === selectedLink);
  const anyVerdict = questions.some((q) => q.verdict);

  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 sm:px-6">
      <header className="py-8">
        <h1 className="text-3xl font-bold tracking-tight">{copy.title}</h1>
        <p className="mt-2 max-w-2xl text-base">{copy.tagline}</p>
        <p className="mt-2 text-xs text-muted">{copy.privacy}</p>
        {!loaded && (
          <a
            href="?sample=counties&q=2"
            className="mt-5 block max-w-2xl rounded-md border-l-4 bg-card p-3 no-underline hover:shadow-sm"
            style={{ borderColor: 'var(--color-broken)' }}
          >
            <span className="block text-sm font-medium">“{copy.exampleQuestion}”</span>
            <span className="mt-1 block text-base font-semibold" style={{ color: 'var(--color-broken)' }}>
              {copy.exampleVerdict}
            </span>
            <span className="mt-0.5 block text-sm">{copy.exampleReason}</span>
            <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="rounded bg-ink px-2 py-1 font-medium text-paper">{copy.exampleOpen}</span>
              <span className="text-muted">{copy.exampleNote}</span>
            </span>
          </a>
        )}
      </header>

      {error && (
        <p role="alert" className="mb-4 rounded border border-broken/40 bg-card p-3 text-sm text-broken">
          {error}
        </p>
      )}

      <Step n={1} title={copy.loadHeading} help={copy.loadHelp} done={!!loaded}>
        {!loaded && <p className="mb-2 text-sm font-medium">{copy.sampleTapHelp}</p>}
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['counties', copy.sampleCounties, copy.sampleCountiesNote],
              ['fec', copy.sampleFec, copy.sampleFecNote],
              ['devices', copy.sampleDevices, copy.sampleDevicesNote],
              ['devices-ddl', copy.sampleDevicesDdl, copy.sampleDevicesDdlNote],
            ] as [SampleId, string, string][]
          ).map(([id, label, note]) => (
            <button
              key={id}
              type="button"
              disabled={!!busy}
              onClick={() => pickSample(id)}
              className="w-full rounded-md border border-line bg-card p-3 text-left hover:border-ink disabled:opacity-50 sm:w-[calc(50%-0.25rem)]"
            >
              <span className="block text-sm font-semibold">{label}</span>
              <span className="mt-0.5 block text-xs text-muted">{note}</span>
            </button>
          ))}
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div>
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                setFiles([...e.dataTransfer.files]);
              }}
              className="flex h-28 w-full items-center justify-center rounded-md border border-dashed border-line bg-card p-3 text-center text-sm text-muted hover:border-ink"
            >
              {files.length ? files.map((f) => f.name).join(', ') : copy.dropFiles}
            </button>
            <input ref={fileInput} type="file" multiple accept=".csv,.tsv,.txt,.parquet,.json,.ndjson,.jsonl,.xlsx,.xlsm,.xls,.ods,.yml,.yaml" className="hidden" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
          </div>
          <textarea
            value={ddl}
            onChange={(e) => setDdl(e.target.value)}
            placeholder={copy.pasteDdl}
            spellCheck={false}
            className="h-28 w-full rounded-md border border-line bg-card p-2 font-mono text-xs"
          />
        </div>
        {(files.length > 0 || ddl.trim().length > 0) && (
        <button type="button" disabled={!!busy} onClick={loadOwn} className="mt-2 rounded bg-ink px-3 py-1.5 text-sm font-medium text-paper disabled:opacity-40">
          {copy.readDdl}
        </button>
        )}
        <p role="status" aria-live="polite" className="mt-2 text-sm text-muted">{busy ?? ""}</p>
        {loaded && (
          <div className="mt-4">
            <ul className="flex flex-wrap gap-2 text-xs">
              {loaded.ws.schema.tables.map((t) => (
                <li key={t.name} className="rounded border border-line bg-card px-2 py-1">
                  <span className="font-mono">{t.name}</span>
                  <span className="text-muted">
                    {' · '}
                    {t.rowCount !== undefined ? copy.rows(t.rowCount) : copy.fromDdl}
                    {' · '}
                    {copy.cols(t.columns.length)}
                  </span>
                </li>
              ))}
            </ul>
            {loaded.files.some((f) => !f.ok || f.warnings.length) && (
              <ul className="mt-2 space-y-1 text-xs">
                {loaded.files.map((f) =>
                  !f.ok ? (
                    <li key={f.file} className="text-broken">
                      {copy.fileSkipped(f.file, f.error ?? '')}
                    </li>
                  ) : (
                    f.warnings.map((w) => (
                      <li key={f.file + w} className="text-weak">
                        <span className="font-mono">{f.file}</span>: {w}
                      </li>
                    ))
                  ),
                )}
              </ul>
            )}
            {loaded.ws.problems.length > 0 && (
              <div className="mt-2 text-xs text-broken">
                <p>{copy.ddlProblems}</p>
                <ul className="list-inside list-disc">
                  {loaded.ws.problems.map((p, i) => (
                    <li key={i}>
                      {p.statement}: {p.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {loaded.declared && loaded.declared.length > 0 && (
              <div className="mt-3">
                <p className="text-xs font-medium uppercase text-muted">{copy.declaredHeading}</p>
                <ul className="mt-1 space-y-1 text-xs">
                  {loaded.declared.map((d, i) => (
                    <li key={i} className={d.status === 'holds' ? 'text-key' : d.status === 'not_checked' ? 'text-muted' : 'text-broken'}>
                      <span className="font-medium">{copy.declaredStatus[d.status]}.</span> {d.detail}
                    </li>
                  ))}
                  {loaded.semantic?.refused.map((r, i) => (
                    <li key={`r${i}`} className="text-muted">
                      {copy.declaredRefused(r.a, r.b, r.entity)}
                    </li>
                  ))}
                  {loaded.semantic?.problems.map((p, i) => (
                    <li key={`p${i}`} className="text-weak">
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Step>

      {loaded && (
        <Step n={2} title={copy.askHeading} help={copy.askHelp}>
          {savedNote && <p className="mb-2 text-sm text-muted">{savedNote}</p>}
          <div className="space-y-2">
            {questions.map((q, i) => (
              <div key={q.id} className="flex gap-2">
                <input
                  value={q.text}
                  placeholder={i === 0 ? copy.askPlaceholder : ''}
                  aria-label={`Question ${i + 1}`}
                  onChange={(e) => setQuestions((qs) => qs.map((x, j) => (j === i ? { id: x.id, text: e.target.value } : x)))}
                  className="min-w-0 flex-1 rounded border border-line bg-card px-2 py-1.5 text-sm"
                />
                {questions.length > 1 && (
                  <button type="button" className="text-xs text-muted underline" onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))}>
                    {copy.remove}
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            {questions.length < MAX_Q && (
              <button
                type="button"
                className="rounded border border-line px-3 py-1.5 text-sm"
                onClick={() => setQuestions((qs) => [...qs, { id: `q${Math.max(0, ...qs.map((x) => Number(x.id.slice(1)) || 0)) + 1}`, text: '' }])}
              >
                {copy.addQuestion}
              </button>
            )}
            <button type="button" disabled={!!busy || !questions.some((q) => q.text.trim())} onClick={draft} className="rounded bg-ink px-3 py-1.5 text-sm font-medium text-paper disabled:opacity-40">
              {copy.draft}
            </button>
          </div>
          <details className="mt-3 max-w-xl text-sm" open={!!geminiKey}>
            <summary className="cursor-pointer text-muted">{copy.modelToggle}</summary>
            <p className="mt-1 text-xs text-muted">{copy.modelHelp}</p>
            <label className="mt-2 block text-xs text-muted">
              {copy.modelKey}
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                className="mt-1 block w-full rounded border border-line bg-card px-2 py-1.5 font-mono text-sm text-ink"
              />
            </label>
            <p className="mt-1 text-xs text-muted">{copy.modelKeyNote}</p>
          </details>
        </Step>
      )}

      {loaded && questions.some((q) => q.mapping) && (
        <Step n={3} title={copy.readHeading} help={copy.readHelp}>
          <div className="space-y-4">
            {questions.map(
              (q, i) =>
                q.mapping && (
                  <div key={q.id}>
                    <p className="mb-1 text-sm font-medium">{q.text}</p>
                    {asks[q.id] && q.mapping.status !== 'confirmed' && (
                      <Clarify
                        ask={asks[q.id]}
                        onChange={(a, m) => {
                          setAsks((x) => ({ ...x, [q.id]: a }));
                          editMapping(i, m);
                        }}
                      />
                    )}
                    <MappingEditor mapping={q.mapping} schema={loaded.ws.schema} onChange={(m) => editMapping(i, m)} onConfirm={() => confirm(i)} note={draftNotes[q.id]} />
                  </div>
                ),
            )}
          </div>
        </Step>
      )}

      {loaded && questions.some((q) => q.mapping) && (
        <Step n={4} title={copy.verdictHeading}>
          {!anyVerdict ? (
            <p className="text-sm text-muted">{copy.verdictWaiting}</p>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap gap-1.5" role="tablist">
                {questions.map((q, i) => (
                  <button
                    key={q.id}
                    type="button"
                    role="tab"
                    aria-selected={i === active}
                    onClick={() => setActive(i)}
                    className={`max-w-full truncate rounded-full border px-3 py-1 text-xs ${i === active ? 'border-ink bg-ink text-paper' : 'border-line bg-card'}`}
                  >
                    {q.id.toUpperCase()} · {q.verdict ? copy.verdict[q.verdict.outcome] : '…'}
                  </button>
                ))}
              </div>
              {activeQ && (
                <div className="space-y-4">
                  <p className="text-sm font-medium">{activeQ.text}</p>
                  {activeQ.verdict ? <VerdictCard verdict={activeQ.verdict} onLink={showLink} /> : <p className="text-sm text-muted">{copy.verdictWaiting}</p>}
                  <div className="rounded-md border border-line bg-card p-3">
                    <h3 className="text-sm font-semibold">{copy.graphHeading}</h3>
                    <p className="text-xs text-muted">{copy.graphHelp}</p>
                    <Graph schema={loaded.ws.schema} links={loaded.links} path={activeQ.verdict?.path ?? []} selected={selectedLink} onSelect={showLink} />
                  </div>
                  <div ref={evidenceRef}>
                    {link && <Evidence link={link} hop={activeQ.verdict?.path.find((h) => h.link === link.id)} onClose={() => setSelectedLink(undefined)} />}
                  </div>
                </div>
              )}
              <div className="mt-6">
                <button type="button" onClick={download} className="rounded bg-ink px-3 py-2 text-sm font-medium text-paper">
                  {copy.download}
                </button>
                <p className="mt-1 text-xs text-muted">{copy.downloadHelp}</p>
              </div>
            </>
          )}
        </Step>
      )}

      {!loaded && (
        <section className="border-t border-line py-6 text-muted" aria-label={copy.laterSteps}>
          <p className="text-xs">{copy.laterSteps}</p>
          <ol className="mt-1 space-y-1 text-base font-semibold text-muted">
            <li>{copy.askHeading}</li>
            <li>{copy.readHeading}</li>
            <li>{copy.verdictHeading}</li>
          </ol>
        </section>
      )}

      <footer className="border-t border-line pt-4 text-xs text-muted">
        <p>{copy.footer}</p>
        <p className="mt-1">{copy.maker}</p>
      </footer>
    </div>
  );
}
