import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/foundation/store.js';
import { CareService } from '../src/service.js';
import { dispatchBoard } from '../src/operations/dispatch.js';
import { waitDesk } from '../src/admissions/waitdesk.js';
import { base, date, desk, director, guardian, otherDesk, requestData, setup } from './support.js';

test('两个独立连接共享持久状态，重复投单返回原来业务回执', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'care-db-'));
  const file = join(folder, 'care.sqlite');
  const first = setup(file);
  const second = new Store(file);
  t.after(() => {
    second.close();
    first.store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  first.family('alpha');
  first.family('bravo');
  first.slot('ice', { capacity: 1, protectedSeats: 0 });
  const request = {
    id: 'fixed-request',
    actor: guardian('alpha'),
    kind: 'request-booking',
    minute: base + 110,
    data: requestData('alpha')
  };
  const receipt = first.service.submit(request);
  const concurrent = new CareService(second);
  const other = concurrent.submit({
    ...request, id: 'another-request', actor: guardian('bravo'), data: requestData('bravo')
  });
  assert.equal(second.snapshot().bookings['book-alpha'].status, 'reserved');
  assert.equal(first.store.snapshot().bookings['book-bravo'].status, 'waiting');
  assert.deepEqual(concurrent.submit({
    ...request,
    data: { childId: 'child-alpha', sessionId: 'ice', bookingId: 'book-alpha' },
    minute: base + 499
  }), receipt);
  assert.equal(second.snapshot().minute, base + 110);
  assert.throws(() => concurrent.submit({ ...request, data: requestData('alpha', 'ice', 'another') }),
    { code: 'command_conflict' });
  assert.throws(() => concurrent.submit({
    ...request, id: 'past-request', minute: base + 109, data: requestData('alpha', 'ice', 'past')
  }), { code: 'clock_regressed' });

  const journal = concurrent.audit(director, receipt.sequence - 1, 1);
  assert.deepEqual(journal.entries, [receipt]);
  assert.equal(journal.next, receipt.sequence);
  assert.deepEqual(concurrent.audit(director, journal.next!, 1, undefined, 'request-booking'),
    { entries: [other], next: null });
  assert.throws(() => concurrent.audit(guardian('alpha'), 0, 10), { code: 'access_denied' });
});

test('批量档案末尾校验失败时不留部分家庭，修正可用同一单号重试', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('original');
  const payload = {
    district: 'north',
    families: [
      { profile: { familyId: 'alpha', guardian: 'guard-alpha', priority: 'assisted' },
        children: [{ childId: 'child-alpha', grade: 7, support: 'assisted' }] },
      { profile: { familyId: 'bravo', guardian: 'guard-bravo', priority: 'standard' },
        children: [{ childId: 'child-original', grade: 9, support: 'general' }] }
    ]
  };
  const before = h.store.snapshot();
  assert.throws(() => h.submit('intake-roster', payload, 1, desk, 'roster-import'), { code: 'already_exists' });
  assert.deepEqual(h.store.snapshot(), before);
  assert.throws(() => h.submit('intake-roster', payload, 1, otherDesk), { code: 'access_denied' });
  payload.families[1].children[0].childId = 'child-bravo';
  const imported = h.submit('intake-roster', payload, 1, desk, 'roster-import');
  assert.deepEqual(imported.result, { district: 'north', families: ['alpha', 'bravo'],
    children: ['child-alpha', 'child-bravo'] });
  assert.equal(h.store.snapshot().children['child-original'].familyId, 'original');
  assert.equal(h.store.snapshot().children['child-bravo'].familyId, 'bravo');
  assert.deepEqual(h.service.audit(director, 0, 10, 'north', 'intake-roster').entries, [imported]);
});

test('值班看板按场次截止和取人情况更新，预测保护席释放仅供值班复核', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('bravo');
  h.slot('ice', { capacity: 2, protectedSeats: 1 });
  h.submit('request-booking', requestData('alpha'), 100, guardian('alpha'));
  h.submit('request-booking', requestData('bravo'), 101, guardian('bravo'));
  h.submit('refresh-district', { district: 'north' }, 500, desk);
  let state = h.store.snapshot();
  const near = dispatchBoard(state, desk, 'north', date, date, 25);
  assert.deepEqual(near.actions.map((action) => [action.action, action.count]), [['release_protection', 1]]);
  assert.deepEqual(near.queues[0].reasons, [{ code: 'seat_unavailable', count: 1 }]);
  const waiting = waitDesk(state, desk, 'ice');
  assert.equal(waiting.remainingSeats, 1);
  assert.equal(waiting.ordinarySeats, 0);
  assert.equal(waiting.waiting[0].bookingId, 'book-bravo');
  assert.throws(() => waitDesk(state, guardian('bravo'), 'ice'), { code: 'access_denied' });
  h.submit('refresh-district', { district: 'north' }, 520, desk);
  state = h.store.snapshot();
  assert.equal(waitDesk(state, desk, 'ice').waiting.length, 0);
  assert.deepEqual(dispatchBoard(state, desk, 'north', date, date, 30).actions.map((action) => action.action),
    ['close_registration']);
  h.submit('close-session', { sessionId: 'ice', revision: 2 }, 550, desk);
  h.submit('arrive', { bookingId: 'book-bravo', revision: 2 }, 600, desk);
  state = h.store.snapshot();
  assert.deepEqual(dispatchBoard(state, desk, 'north', date, date, 60).actions.map((action) => action.action),
    ['confirm_pickup']);
  h.submit('depart', { bookingId: 'book-bravo', revision: 3 }, 650, desk);
  assert.deepEqual(dispatchBoard(h.store.snapshot(), desk, 'north', date, date, 10).actions
    .map((action) => [action.action, action.count]), [['settle', 2]]);
});
