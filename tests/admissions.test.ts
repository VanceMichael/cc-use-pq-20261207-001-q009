import { test } from 'node:test';
import assert from 'node:assert/strict';
import { familyStatement, calendar } from '../src/operations/inquiries.js';
import { readNotices } from '../src/admissions/notices.js';
import { creditBalance } from '../src/admissions/credits.js';
import { reconciliation } from '../src/operations/reconciliation.js';
import { base, date, desk, director, guardian, operator, requestData, setup } from './support.js';

test('候补队列跳过暂时不可办理的家庭并保留后续顺序', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('bravo');
  h.family('charlie', 'assisted', 4, 'assisted');
  h.family('delta');
  h.slot('ice', { capacity: 2 });
  h.slot('other', { siteId: 'hill', capacity: 2, protectedSeats: 0 });
  h.submit('request-booking', requestData('bravo', 'other', 'conflict'), 100, guardian('bravo'));
  h.submit('request-booking', requestData('alpha'), 100, guardian('alpha'));
  h.submit('request-booking', requestData('bravo'), 101, guardian('bravo'));
  h.submit('request-booking', requestData('delta'), 102, guardian('delta'));
  h.submit('request-booking', requestData('charlie'), 103, guardian('charlie'));

  let state = h.store.snapshot();
  assert.equal(state.bookings['book-charlie'].status, 'reserved');
  assert.equal(state.bookings['book-bravo'].status, 'waiting');
  assert.equal(state.bookings['book-delta'].reason, 'seat_unavailable');
  h.submit('cancel-booking', { currentId: 'book-alpha', revision: 2, reason: '家庭计划变化' },
    110, guardian('alpha'));
  state = h.store.snapshot();
  assert.equal(state.bookings['book-delta'].status, 'reserved');
  assert.equal(state.bookings['book-bravo'].status, 'waiting');
  assert.equal(familyStatement(state, guardian('bravo'), 'bravo').bookings
    .find((booking) => booking.id === 'book-bravo')?.reason, 'schedule_conflict');

  h.submit('cancel-booking', { currentId: 'conflict', revision: 2, reason: '改换时间' },
    111, guardian('bravo'));
  state = h.store.snapshot();
  assert.equal(familyStatement(state, guardian('bravo'), 'bravo').bookings
    .find((booking) => booking.id === 'book-bravo')?.reason, 'seat_unavailable');
  h.submit('resize-session', { sessionId: 'ice', revision: 2, capacity: 3, protectedSeats: 1 }, 112, desk);
  state = h.store.snapshot();
  assert.equal(state.bookings['book-bravo'].status, 'reserved');
  assert.equal(state.credits.filter((line) => line.bookingId === 'book-bravo').length, 1);
  assert.deepEqual(readNotices(state, { actor: guardian('bravo') }, 'bravo', false).map((line) => line.kind),
    ['reserved', 'waitlisted', 'cancelled', 'reserved']);
  assert.equal(reconciliation(state).consistent, true);
});

test('保护席开放边界在同一业务分钟内一致', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('bravo');
  h.family('charlie');
  h.slot('ice', { capacity: 2 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('request-booking', requestData('bravo'), 111, guardian('bravo'));

  h.submit('refresh-district', { district: 'north' }, 519, desk);
  const before = calendar(h.store.snapshot(), guardian('bravo'), 'north', date, date)[0];
  assert.equal(before.vacant, 1);
  assert.equal(before.generalVacant, 0);
  h.submit('refresh-district', { district: 'north' }, 520, desk);
  const state = h.store.snapshot();
  assert.equal(state.bookings['book-bravo'].status, 'reserved');
  assert.equal(calendar(state, guardian('bravo'), 'north', date, date)[0].generalVacant, 0);
  h.submit('request-booking', requestData('charlie'), 549, guardian('charlie'));
  h.submit('close-session', { sessionId: 'ice', revision: 2 }, 550, operator);
  const closed = h.store.snapshot();
  assert.equal(closed.bookings['book-charlie'].reason, '候补已截止');
  assert.equal(closed.bookings['book-bravo'].status, 'reserved');
  assert.throws(() => h.submit('request-booking', requestData('charlie', 'ice', 'later'), 550,
    guardian('charlie')), { code: 'booking_closed' });
});

test('家庭限额和体验账户在取消时解除，候补可在另一服务点确认', (t) => {
  const h = setup(undefined, { familyLimit: 1, creditLimit: 2 });
  t.after(() => h.store.close());
  h.family('alpha');
  h.submit('register-child', { childId: 'child-second', familyId: 'alpha', grade: 6, support: 'general' });
  h.slot('ice', { capacity: 1, protectedSeats: 0 });
  h.slot('second', { siteId: 'hill', capacity: 1, protectedSeats: 0, start: 670, end: 720 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('request-booking', { bookingId: 'waiting', sessionId: 'second', childId: 'child-second' }, 111,
    guardian('alpha'));
  let state = h.store.snapshot();
  assert.equal(state.bookings.waiting.reason, 'family_limit');
  assert.deepEqual(creditBalance(state, 'alpha', state.policies.winter),
    { limit: 2, held: 2, spent: 0, available: 0 });
  h.submit('cancel-booking', { currentId: 'book-alpha', revision: 2, reason: '只参加下午场' },
    112, guardian('alpha'));
  state = h.store.snapshot();
  assert.equal(state.bookings.waiting.status, 'reserved');
  assert.deepEqual(state.credits.map((line) => [line.bookingId, line.operation]),
    [['book-alpha', 'hold'], ['book-alpha', 'release'], ['waiting', 'hold']]);
});

test('改约成功时沿用本家庭政策点数，失败则回滚原席位和候补变动', (t) => {
  const h = setup(undefined, { familyLimit: 1, creditLimit: 2 });
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('bravo');
  h.slot('ice', { capacity: 1, protectedSeats: 0 });
  h.slot('second', { siteId: 'hill', capacity: 1, protectedSeats: 0 });
  h.slot('third', { siteId: 'hill', capacity: 1, protectedSeats: 0, start: 660, end: 720 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('request-booking', requestData('bravo', 'second'), 110, guardian('bravo'));

  const initial = h.store.snapshot();
  const journal = h.service.audit(director, 0, 100);
  assert.throws(() => h.submit('move-booking', {
    currentId: 'book-alpha', revision: 2, bookingId: 'replacement', sessionId: 'second'
  }, 111, guardian('alpha')), { code: 'seat_unavailable' });
  assert.deepEqual(h.store.snapshot(), initial);
  assert.deepEqual(h.service.audit(director, 0, 100), journal);

  h.submit('move-booking', {
    currentId: 'book-alpha', revision: 2, bookingId: 'replacement', sessionId: 'third'
  }, 112, guardian('alpha'));
  const final = h.store.snapshot();
  assert.equal(final.bookings['book-alpha'].status, 'cancelled');
  assert.equal(final.bookings.replacement.status, 'reserved');
  assert.equal(final.bookings.replacement.sessionId, 'third');
  assert.deepEqual(creditBalance(final, 'alpha', final.policies.winter),
    { limit: 2, held: 2, spent: 0, available: 0 });
  assert.equal(reconciliation(final).consistent, true);
});

test('未经授权的查询不暴露家庭记录且停用档案不能排队', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('charlie', 'assisted', 4, 'assisted');
  h.family('junior', 'standard', 1);
  h.slot('ice', { siteId: 'gym', protectedSeats: 0 });
  assert.throws(() => h.submit('request-booking', requestData('alpha'), 110, guardian('charlie')),
    { code: 'access_denied' });
  assert.throws(() => h.submit('request-booking', requestData('charlie'), 110, guardian('charlie')),
    { code: 'support_unavailable' });
  assert.throws(() => h.submit('request-booking', requestData('junior'), 110, guardian('junior')),
    { code: 'grade_not_covered' });
  h.submit('suspend-child', { childId: 'child-alpha', reason: '学籍调整' }, 110, desk);
  assert.throws(() => h.submit('request-booking', requestData('alpha'), 110, guardian('alpha')),
    { code: 'inactive_applicant' });
  assert.throws(() => familyStatement(h.store.snapshot(), guardian('charlie'), 'alpha'), { code: 'access_denied' });
  h.submit('release-roster-entry', { childId: 'child-alpha' }, 111, desk);
  h.submit('request-booking', requestData('alpha'), 111, guardian('alpha'));
  assert.equal(h.store.snapshot().bookings['book-alpha'].status, 'reserved');
});

test('通知回执只标记指定家庭的可见历史且版本冲突不覆盖已确认信息', (t) => {
  const h = setup();
  t.after(() => h.store.close());
  h.family('alpha');
  h.family('bravo');
  h.slot('ice', { protectedSeats: 0 });
  h.submit('request-booking', requestData('alpha'), 110, guardian('alpha'));
  h.submit('request-booking', requestData('bravo'), 110, guardian('bravo'));
  let state = h.store.snapshot();
  const alpha = readNotices(state, { actor: guardian('alpha') }, 'alpha', true)[0];
  const bravo = readNotices(state, { actor: guardian('bravo') }, 'bravo', true)[0];
  assert.throws(() => h.submit('acknowledge', { familyId: 'alpha', through: Number(bravo.id.slice(7)) },
    111, guardian('alpha')), { code: 'notice_scope' });
  h.submit('acknowledge', { familyId: 'alpha', through: Number(alpha.id.slice(7)) }, 111, guardian('alpha'));
  assert.throws(() => h.submit('cancel-booking', { currentId: 'book-alpha', revision: 1, reason: '重复旧材料' },
    111, guardian('alpha')), { code: 'stale_revision' });
  state = h.store.snapshot();
  assert.equal(state.notices[alpha.id].readAt, base + 111);
  assert.equal(state.notices[bravo.id].readAt, undefined);
  assert.equal(state.bookings['book-alpha'].status, 'reserved');
});
