import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roster } from '../src/admissions/bookings.js';
import { readNotices } from '../src/admissions/notices.js';
import { districtReport, familyStatement, settlementReport } from '../src/operations/inquiries.js';
import { siteTraffic, siteWorkload } from '../src/operations/workload.js';
import { reconciliation } from '../src/operations/reconciliation.js';
import { base, date, desk, guardian, operator, otherDesk, requestData, setup } from './support.js';

test('签到、补登及结算同时影响名单、账本和地区报表', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  for (const id of ['alpha', 'bravo', 'charlie']) {
    h.family(id);
  }
  h.slot('ice', { protectedSeats: 0 });
  h.slot('later', { siteId: 'hill', start: 810, end: 870, capacity: 2, protectedSeats: 0,
    bookingClose: base + 780, creditCost: 3 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('request-booking', requestData('bravo'), 110, guardian('bravo'));
  h.submit('request-booking', requestData('charlie'), 110, guardian('charlie'));
  h.submit('request-booking', requestData('bravo', 'later', 'later-bravo'), 110, guardian('bravo'));
  assert.equal(h.store.snapshot().bookings['later-bravo'].reason, 'insufficient_credit');
  h.submit('close-session', { sessionId: 'ice', revision: 2 }, 550, operator);
  assert.throws(() => h.submit('arrive', { bookingId: 'book-alpha', revision: 2 }, 599, operator),
    { code: 'outside_arrival_window' });
  h.submit('arrive', { bookingId: 'book-alpha', revision: 2 }, 600, operator);
  assert.throws(() => h.submit('arrive', { bookingId: 'book-bravo', revision: 2 }, 611, operator),
    { code: 'outside_arrival_window' });
  h.submit('correct-visit', { bookingId: 'book-charlie', revision: 2, arrival: base + 604,
    departure: base + 632, reason: '依据当日纸本签到确认' }, 635, desk);
  const waitingPickup = h.store.snapshot();
  assert.equal(siteWorkload(waitingPickup, operator, 'riverside', date).sessions[0].pendingPickup, 1);
  assert.throws(() => h.submit('settle', { sessionId: 'ice', revision: 3 }, 660, desk),
    { code: 'outstanding_pickups' });
  assert.deepEqual(h.store.snapshot(), waitingPickup);

  h.submit('depart', { bookingId: 'book-alpha', revision: 3 }, 660, operator);
  h.submit('settle', { sessionId: 'ice', revision: 3 }, 660, desk);
  const state = h.store.snapshot();
  const summary = settlementReport(state, operator, 'ice');
  assert.deepEqual(summary.summary, {
    sessionId: 'ice', minute: base + 660, enrollment: 3, attended: 2, missed: 1,
    released: 2, creditUsed: 4, revision: 1
  });
  assert.deepEqual(summary.entries.map((row) => [row.childId, row.redeemed, row.returned]),
    [['child-alpha', 2, 0], ['child-bravo', 0, 2], ['child-charlie', 2, 0]]);
  assert.equal(state.bookings['later-bravo'].status, 'reserved');
  assert.equal(familyStatement(state, guardian('bravo'), 'bravo').credits[0].available, 1);
  assert.equal(roster(state, { actor: operator }, 'ice').entries[0].status, 'attended');
  assert.deepEqual(districtReport(state, desk, 'north', date, date).days[0], {
    day: date, offeredSeats: 5, cancelledSessions: 0, openSessions: 1, settledSessions: 1,
    attended: 2, missed: 1, redeemed: 4, returned: 2
  });
  assert.deepEqual(readNotices(state, { actor: guardian('charlie') }, 'charlie', false)
    .map((notice) => notice.kind), ['reserved', 'attendance_corrected']);
  assert.equal(reconciliation(state).consistent, true);
  assert.throws(() => h.submit('correct-visit', { bookingId: 'book-charlie', revision: 4, arrival: base + 604,
    departure: base + 633, reason: '结算后尝试再更正' }, 661, desk), { code: 'visit_unavailable' });
});

test('撤销未开始场次使已有预约到账释放并停止发放通知以外的承诺', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('bravo');
  h.slot('ice', { capacity: 1, protectedSeats: 0 });
  h.slot('switch', { siteId: 'hill', capacity: 1, protectedSeats: 0, creditCost: 3 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('request-booking', requestData('bravo'), 110, guardian('bravo'));
  h.submit('request-booking', requestData('alpha', 'switch', 'book-switch'), 110, guardian('alpha'));
  assert.throws(() => h.submit('cancel-session', { sessionId: 'ice', revision: 2, reason: '场馆停用' }, 120, operator),
    { code: 'access_denied' });
  h.submit('cancel-session', { sessionId: 'ice', revision: 2, reason: '场馆停用' }, 120, desk);
  const state = h.store.snapshot();
  assert.equal(state.sessions.ice.state, 'cancelled');
  assert.equal(state.bookings['book-alpha'].reason, '场馆停用');
  assert.equal(state.bookings['book-bravo'].status, 'cancelled');
  assert.equal(state.bookings['book-switch'].status, 'reserved');
  assert.equal(state.credits.filter((line) => line.bookingId === 'book-bravo').length, 0);
  assert.equal(districtReport(state, desk, 'north', date, date).days[0].offeredSeats, 1);
  assert.equal(districtReport(state, desk, 'north', date, date).days[0].cancelledSessions, 1);
  assert.equal(reconciliation(state).consistent, true);
});

test('场馆客流同时刻先合算净变动并在午夜正确结转', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('bravo');
  h.slot('ice', { start: 1400, end: 1430, bookingClose: base + 1390, protectedSeats: 0 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('request-booking', requestData('bravo'), 110, guardian('bravo'));
  h.submit('close-session', { sessionId: 'ice', revision: 2 }, 1390, operator);
  h.submit('arrive', { bookingId: 'book-alpha', revision: 2 }, 1400, operator);
  h.submit('depart', { bookingId: 'book-alpha', revision: 3 }, 1401, operator);
  h.submit('arrive', { bookingId: 'book-bravo', revision: 2 }, 1401, operator);
  h.submit('depart', { bookingId: 'book-bravo', revision: 3 }, 1444, operator);
  const state = h.store.snapshot();
  const current = siteTraffic(state, operator, 'riverside', date, 1).intervals.at(-1);
  assert.deepEqual(current, {
    start: base + 1380, end: base + 1440, arrivals: 2, departures: 1, concurrent: 1, peak: 1
  });
  const next = siteTraffic(state, operator, 'riverside', '2027-01-16', 3);
  assert.equal(next.initial, 1);
  assert.equal(next.intervals[0].departures, 1);
  assert.equal(next.intervals[0].concurrent, 0);
  assert.throws(() => siteTraffic(state, otherDesk, 'riverside', date, 1), { code: 'access_denied' });
  assert.throws(() => siteTraffic(state, operator, 'riverside', date, 5), { code: 'invalid_interval' });
});

test('对账定位损坏的点数、访问和聚合结果', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.slot('ice', { protectedSeats: 0 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('close-session', { sessionId: 'ice', revision: 2 }, 550, operator);
  h.submit('arrive', { bookingId: 'book-alpha', revision: 2 }, 600, operator);
  h.submit('depart', { bookingId: 'book-alpha', revision: 3 }, 660, operator);
  h.submit('settle', { sessionId: 'ice', revision: 3 }, 660, desk);
  const state = h.store.snapshot();
  assert.equal(reconciliation(state).consistent, true);

  delete state.visits['book-alpha'].departure;
  state.credits[0].units = 1;
  state.settlements.ice.attended = 2;
  const report = reconciliation(state);
  assert.equal(report.consistent, false);
  assert.equal(report.creditEntries, 2);
  assert.ok(report.findings.some((finding) => finding.category === 'visit' && finding.reference === 'book-alpha'));
  assert.ok(report.findings.some((finding) => finding.category === 'credit' && finding.reference === 'book-alpha'));
  assert.ok(report.findings.some((finding) => finding.category === 'settlement' && finding.reference === 'ice'));
  assert.equal(reconciliation(h.store.snapshot()).consistent, true);
});
