import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkModelMapping, draftWithModel, MAPPING_SCHEMA } from '../src/core/model-draft';
import { buildWorkspace } from '../src/core/workspace';
import { nodeRunner } from '../src/engine/node';

let db: Awaited<ReturnType<typeof nodeRunner>>;
let ws: Awaited<ReturnType<typeof buildWorkspace>>;
beforeAll(async () => {
  db = await nodeRunner();
  await db.run(`CREATE TABLE trips AS SELECT * FROM (VALUES ('1','132','2','12.5','2024-01-03'),('2','4','1','8.0','2024-01-04')) t(trip_id, PULocationID, payment_type, fare_amount, pickup_date)`);
  await db.run(`CREATE TABLE zones AS SELECT * FROM (VALUES ('132','JFK Airport','Queens'),('4','Alphabet City','Manhattan')) t(LocationID, Zone, Borough)`);
  ws = await buildWorkspace(db, ['trips', 'zones']);
});
afterAll(() => db.close());

describe('drafting with a model', () => {
  it('gives the model names, types and example values, never rows, and asks for the schema', async () => {
    let seen = '';
    let schema: object = {};
    await draftWithModel('fares by borough', ws.schema, ws.profiles, async (prompt, s) => {
      seen = prompt;
      schema = s;
      return JSON.stringify({ measure: { concept: 'fares', status: 'bound', binding: 'trips.fare_amount', kind: 'sum' }, filters: [], grain: [] });
    }, db);
    expect(seen).toContain('table trips (2 rows)');
    expect(seen).toContain('Borough: text');
    expect(seen).toContain('"Queens"');
    expect(seen).not.toContain('12.5'); // a measure's values are never sent
    expect(schema).toBe(MAPPING_SCHEMA);
  });

  it('keeps real bindings, turns invented ones into "not held", and fixes case', () => {
    const { mapping, dropped } = checkModelMapping(
      JSON.stringify({
        measure: { concept: 'fares', status: 'bound', binding: 'TRIPS.Fare_Amount', kind: 'sum' },
        filters: [
          { concept: 'JFK', status: 'bound', binding: 'zones.Zone', op: '=', value: 'JFK Airport' },
          { concept: 'January 2024', status: 'bound', binding: 'trips.pickup_date', op: '>=', value: '2024-01-01' },
        ],
        grain: [{ concept: 'driver', status: 'bound', binding: 'trips.driver_id' }],
      }),
      ws.schema,
    );
    expect(mapping.drafted_by).toBe('model');
    expect(mapping.status).toBe('draft');
    expect(mapping.measure).toMatchObject({ binding: 'trips.fare_amount', kind: 'sum', status: 'bound' });
    expect(mapping.filters[0]).toMatchObject({ binding: 'zones.Zone', op: '=', value: 'JFK Airport', applied: true });
    expect(mapping.filters[1]).toMatchObject({ op: '>=', value: '2024-01-01' });
    expect(mapping.grain[0]).toMatchObject({ concept: 'driver', status: 'absent' });
    expect(dropped).toEqual(['driver (trips.driver_id)']);
  });

  it('refuses a reply that is not a reading, and cleans up odd kinds and ops', () => {
    expect(() => checkModelMapping('Sure! Here is the answer: 42', ws.schema)).toThrow();
    const { mapping } = checkModelMapping(JSON.stringify({ measure: { concept: 'x', status: 'bound', binding: 'trips', kind: 'median' }, filters: [{ concept: 'y', status: 'bound', binding: 'trips.payment_type', op: 'LIKE', value: 2 }], grain: [] }), ws.schema);
    expect(mapping.measure).toMatchObject({ binding: 'trips', kind: 'count' });
    expect(mapping.filters[0]).toMatchObject({ op: '=', value: '2' });
  });
});
