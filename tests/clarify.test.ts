import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyAnswers, clarifyQuestions, dateRange } from '../src/core/clarify';
import { draftMapping } from '../src/core/mapping';
import { buildWorkspace } from '../src/core/workspace';
import { nodeRunner } from '../src/engine/node';

describe('date phrases', () => {
  it('reads the ranges people type', () => {
    expect(dateRange('revenue by month 2022')).toMatchObject({ from: '2022-01-01', to: '2023-01-01' });
    expect(dateRange('How many invoices did we send out between 2022 and 2023?')).toMatchObject({ from: '2022-01-01', to: '2024-01-01' });
    expect(dateRange('payments between March and June 2024')).toMatchObject({ from: '2024-03-01', to: '2024-07-01' });
    expect(dateRange('tolls from January 10 to January 20, 2024')).toMatchObject({ from: '2024-01-10', to: '2024-01-21' });
    expect(dateRange('orders in December 2023')).toMatchObject({ from: '2023-12-01', to: '2024-01-01' });
    expect(dateRange('movies from 1995')).toBeUndefined();
  });
});

let db: Awaited<ReturnType<typeof nodeRunner>>;
let ws: Awaited<ReturnType<typeof buildWorkspace>>;
beforeAll(async () => {
  db = await nodeRunner();
  await db.run(`CREATE TABLE film AS SELECT CAST(i AS VARCHAR) AS film_id, 'Film ' || i AS title FROM range(1, 11) t(i)`);
  await db.run(`CREATE TABLE inventory AS SELECT CAST(i AS VARCHAR) AS inventory_id, CAST(((i - 1) % 10) + 1 AS VARCHAR) AS film_id FROM range(1, 31) t(i)`);
  await db.run(`CREATE TABLE rental AS SELECT CAST(i AS VARCHAR) AS rental_id, CAST(((i - 1) % 30) + 1 AS VARCHAR) AS inventory_id, strftime(DATE '2023-01-01' + INTERVAL (i) DAY, '%Y-%m-%d') AS rental_date FROM range(1, 201) t(i)`);
  ws = await buildWorkspace(db, ['film', 'inventory', 'rental']);
});
afterAll(() => db.close());

describe('asking instead of guessing', () => {
  it('asks what to count and by what, with real values, and the answers fill the reading', async () => {
    const text = 'which film gets rented the most?';
    const d = await draftMapping(text, ws.schema, ws.profiles, db);
    const qs = await clarifyQuestions(text, ws.schema, ws.profiles, d, db);
    const measure = qs.find((q) => q.slot === 'measure')!;
    const grain = qs.find((q) => q.slot === 'grain')!;
    const mi = measure.options.findIndex((o) => o.set.measure?.binding === 'rental.rental_id');
    const gi = grain.options.findIndex((o) => o.set.grain?.binding === 'film.title');
    expect(mi).toBeGreaterThanOrEqual(0);
    expect(gi).toBeGreaterThanOrEqual(0);
    expect(grain.options[gi].samples[0]).toMatch(/^Film /);
    expect(measure.options.at(-1)!.label).toBe('not in these tables');
    const m = applyAnswers(d, [
      { q: measure, option: mi },
      { q: grain, option: gi },
    ]);
    expect(m.measure.binding).toBe('rental.rental_id');
    expect(m.grain[0].binding).toBe('film.title');
    expect(m.status).toBe('draft'); // still needs confirming
  });

  it('asks which date column a date phrase means, and the answer replaces the guess', async () => {
    const text = 'rentals by month 2023';
    const d = await draftMapping(text, ws.schema, ws.profiles, db);
    const qs = await clarifyQuestions(text, ws.schema, ws.profiles, d, db);
    const f = qs.find((q) => q.slot === 'filter')!;
    expect(f.options[0].set.filters!.map((x) => `${x.binding}${x.op}${x.value}`)).toEqual(['rental.rental_date>=2023-01-01', 'rental.rental_date<2024-01-01']);
    const m = applyAnswers(d, [{ q: f, option: 0 }]);
    expect(m.filters.filter((x) => x.binding === 'rental.rental_date')).toHaveLength(2);
  });

  it('asks nothing when the draft is the clear pick', async () => {
    const text = 'How many rentals are there?';
    const d = await draftMapping(text, ws.schema, ws.profiles, db);
    expect(d.measure.binding).toBe('rental.rental_id');
    expect(await clarifyQuestions(text, ws.schema, ws.profiles, d, db)).toEqual([]);
  });
});
