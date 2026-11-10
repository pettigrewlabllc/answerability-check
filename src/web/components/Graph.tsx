// The entity graph: tables as nodes, links as lines coloured by class, the question's path drawn heavier.
import { useState } from 'react';
import type { Link, LinkClass } from '../../core/links';
import type { Hop } from '../../core/verdict';
import type { Schema } from '../../core/schema';
import { copy } from '../copy';

export const CLASS_COLOR: Record<LinkClass, string> = {
  key: 'var(--color-key)',
  declared: 'var(--color-declared)',
  weak: 'var(--color-weak)',
  broken: 'var(--color-broken)',
  entity_match: 'var(--color-entity)',
  many_to_many: 'var(--color-m2m)',
  name_collision: 'var(--color-collision)',
  none: 'var(--color-collision)',
};

const LEGEND: LinkClass[] = ['key', 'declared', 'weak', 'broken', 'many_to_many', 'entity_match', 'name_collision'];

const CROWDED = 7;

export function Graph({ schema, links: allLinks, path, selected, onSelect }: { schema: Schema; links: Link[]; path: Hop[]; selected?: string; onSelect: (id: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  // Past seven tables the full picture is a hairball: show the question's path and what touches it.
  const pathTables = new Set(path.flatMap((h) => [h.from, h.to]));
  const focus = !showAll && schema.tables.length > CROWDED && pathTables.size > 0;
  const near = new Set(pathTables);
  if (focus) for (const l of allLinks) if (pathTables.has(l.a.table) || pathTables.has(l.b.table)) (near.add(l.a.table), near.add(l.b.table));
  const names = schema.tables.map((t) => t.name).filter((n) => !focus || near.has(n));
  const links = allLinks.filter((l) => names.includes(l.a.table) && names.includes(l.b.table));
  const W = 760;
  const nodeW = (n: string) => Math.max(96, n.length * 7.4 + 22);
  const maxW = Math.max(...names.map(nodeW), 96);
  const H = names.length <= 2 ? 220 : names.length <= 4 ? 340 : 420;
  const cx = W / 2;
  const cy = H / 2;
  const rx = W / 2 - maxW / 2 - 8;
  const ry = H / 2 - 30;
  // Two tables side by side; more go round an ellipse sized so the boxes never overlap.
  const angle = (i: number) => (names.length === 2 ? Math.PI * i : (2 * Math.PI * i) / names.length - Math.PI / 2);
  const pos = new Map(names.map((n, i) => [n, { x: cx + rx * Math.cos(angle(i)), y: cy + ry * Math.sin(angle(i)) }]));
  const onPath = new Set(path.map((h) => h.link));
  // several links between the same two tables: fan them out a little
  const pairCount = new Map<string, number>();

  return (
    <div>
      <div className="-mx-3 overflow-x-auto px-3" tabIndex={0} role="group" aria-label={copy.graphHeading}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[620px]" role="img" aria-label={copy.graphHeading}>
        {links.map((l) => {
          const a = pos.get(l.a.table)!;
          const b = pos.get(l.b.table)!;
          const key = [l.a.table, l.b.table].sort().join('|');
          const k = pairCount.get(key) ?? 0;
          pairCount.set(key, k + 1);
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const bend = (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 28;
          const qx = mx + (-dy / len) * bend;
          const qy = my + (dx / len) * bend;
          const heavy = onPath.has(l.id);
          const sel = selected === l.id;
          // On the question's path, a hop is drawn as it behaves for this question (a filter can break a key).
          const hop = path.find((h) => h.link === l.id);
          const cls = hop ? (hop.cls === 'none' ? 'broken' : hop.cls) : l.class;
          const color = CLASS_COLOR[cls];
          const d = `M ${a.x} ${a.y} Q ${qx} ${qy} ${b.x} ${b.y}`;
          return (
            <g key={l.id} className="cursor-pointer" onClick={() => onSelect(l.id)}>
              <path d={d} stroke="transparent" strokeWidth={16} fill="none" />
              <path
                d={d}
                stroke={color}
                strokeWidth={sel ? 5 : heavy ? 4 : 1.75}
                strokeDasharray={cls === 'name_collision' ? '4 4' : cls === 'entity_match' ? '9 4' : undefined}
                fill="none"
                opacity={path.length && !heavy && !sel ? 0.35 : 1}
              >
                <title>{`${l.id}: ${l.why}`}</title>
              </path>
              <text x={qx} y={qy - 4} textAnchor="middle" className="fill-muted text-[11px]">
                {l.id}
              </text>
            </g>
          );
        })}
        {names.map((n) => {
          const p = pos.get(n)!;
          const t = schema.tables.find((x) => x.name === n)!;
          const w = nodeW(n);
          const lit = pathTables.has(n);
          return (
            <g key={n}>
              <rect x={p.x - w / 2} y={p.y - 18} width={w} height={36} rx={6} fill="var(--color-card)" stroke={lit ? 'var(--color-ink)' : 'var(--color-line)'} strokeWidth={lit ? 2 : 1} />
              <text x={p.x} y={p.y - 2} textAnchor="middle" className="fill-ink font-mono text-[12px]">
                {n}
              </text>
              <text x={p.x} y={p.y + 12} textAnchor="middle" className="fill-muted text-[10px]">
                {t.rowCount !== undefined ? copy.rows(t.rowCount) : copy.fromDdl}
              </text>
            </g>
          );
        })}
      </svg>
      </div>
      {schema.tables.length > CROWDED && pathTables.size > 0 && (
        <button type="button" className="mt-2 text-xs underline" onClick={() => setShowAll(!showAll)}>
          {showAll ? copy.graphFocus : copy.graphShowAll(schema.tables.length)}
        </button>
      )}
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {LEGEND.map((c) => (
          <li key={c} className="flex items-center gap-1.5">
            <svg width="22" height="6" aria-hidden>
              <line x1="0" y1="3" x2="22" y2="3" stroke={CLASS_COLOR[c]} strokeWidth="2.5" strokeDasharray={c === 'name_collision' ? '4 3' : c === 'entity_match' ? '7 3' : undefined} />
            </svg>
            {copy.legend[c]}
          </li>
        ))}
      </ul>
    </div>
  );
}
