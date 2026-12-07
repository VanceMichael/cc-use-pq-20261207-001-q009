import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './foundation/store.js';
import type { Principal } from './foundation/model.js';
import { dayStart } from './foundation/validation.js';
import { CareService } from './service.js';
import { districtReport, familyStatement } from './operations/inquiries.js';
import { reconciliation } from './operations/reconciliation.js';

const date = '2027-01-18';
const beginning = dayStart(date);
const director: Principal = { id: 'guide', role: 'director', scope: 'all' };
const desk: Principal = { id: 'north-desk', role: 'desk', scope: 'north' };
const attendant: Principal = { id: 'north-attendant', role: 'provider', scope: 'garden' };

function guardian(family: string): Principal {
  return { id: 'guardian-' + family, role: 'guardian', scope: family };
}

function main(database: string) {
  let store = new Store(database);
  try {
    let service = new CareService(store);
    let sequence = 0;
    function submit(kind: string, data: Record<string, unknown>, offset = 0, actor = director) {
      return service.submit({ id: 'demo-' + ++sequence, actor, kind, data, minute: beginning + offset });
    }

    submit('register-policy', {
      policyId: 'snow', district: 'north', fromDay: date, toDay: '2027-01-22',
      familyLimit: 1, creditLimit: 3, releaseAhead: 30, grace: 15
    });
    submit('register-site', {
      siteId: 'garden', district: 'north', name: '北区花园服务点',
      provider: attendant.id, accessible: true
    }, 0, desk);
    submit('intake-roster', {
      district: 'north',
      families: ['pine', 'bamboo', 'plum'].map((id) => ({
        profile: { familyId: id, guardian: guardian(id).id, priority: id === 'plum' ? 'assisted' : 'standard' },
        children: [{ childId: 'child-' + id, grade: 5, support: id === 'plum' ? 'assisted' : 'general' }]
      }))
    }, 0, desk);
    submit('make-session', {
      sessionId: 'ice', siteId: 'garden', policyId: 'snow', mode: 'ice',
      day: date, start: 600, end: 660, minGrade: 4, maxGrade: 6,
      capacity: 2, protectedSeats: 1, creditCost: 1,
      bookingOpen: beginning + 500, bookingClose: beginning + 590
    }, 490, attendant);
    submit('publish-session', { sessionId: 'ice', revision: 1 }, 490, desk);

    for (const id of ['pine', 'bamboo', 'plum']) {
      submit('request-booking', { bookingId: 'booking-' + id, sessionId: 'ice', childId: 'child-' + id },
        500, guardian(id));
    }
    assert.equal(store.snapshot().bookings['booking-bamboo'].status, 'waiting');
    submit('cancel-booking', { currentId: 'booking-pine', revision: 2, reason: '家庭提前取消' },
      510, guardian('pine'));
    assert.equal(store.snapshot().bookings['booking-bamboo'].status, 'reserved');

    const persisted = store.snapshot();
    store.close();
    store = new Store(database);
    service = new CareService(store);
    assert.deepEqual(store.snapshot(), persisted);
    submit('close-session', { sessionId: 'ice', revision: 2 }, 590, attendant);
    submit('arrive', { bookingId: 'booking-bamboo', revision: 2 }, 600, attendant);
    assert.throws(() => submit('settle', { sessionId: 'ice', revision: 3 }, 660, desk),
      { code: 'outstanding_pickups' });
    submit('depart', { bookingId: 'booking-bamboo', revision: 3 }, 660, attendant);
    submit('settle', { sessionId: 'ice', revision: 3 }, 660, desk);

    const final = store.snapshot();
    const summary = districtReport(final, desk, 'north', date, date).days[0];
    assert.equal(summary.attended, 1);
    assert.equal(summary.missed, 1);
    assert.equal(summary.redeemed, 1);
    assert.equal(summary.returned, 1);
    assert.equal(familyStatement(final, guardian('pine'), 'pine').credits[0].available, 3);
    assert.equal(familyStatement(final, guardian('bamboo'), 'bamboo').credits[0].available, 2);
    assert.equal(familyStatement(final, guardian('plum'), 'plum').credits[0].available, 3);
    const integrity = reconciliation(final);
    assert.equal(integrity.consistent, true);
    process.stdout.write(JSON.stringify({ district: 'north', summary, integrity }, null, 2) + '\n');
  } finally {
    store.close();
  }
}

const directory = mkdtempSync(join(tmpdir(), 'winter-care-'));
try {
  main(join(directory, 'demo.sqlite'));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
