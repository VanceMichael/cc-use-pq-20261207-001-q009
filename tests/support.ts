import type { Principal } from '../src/foundation/model.js';
import { Store } from '../src/foundation/store.js';
import { dayStart } from '../src/foundation/validation.js';
import { CareService } from '../src/service.js';

export const date = '2027-01-15';
export const base = dayStart(date);
export const director: Principal = { id: 'director', role: 'director', scope: 'all' };
export const desk: Principal = { id: 'desk-north', role: 'desk', scope: 'north' };
export const operator: Principal = { id: 'staff', role: 'provider', scope: 'riverside' };
export const otherDesk: Principal = { id: 'desk-south', role: 'desk', scope: 'south' };

export function guardian(family: string): Principal {
  return { id: 'guard-' + family, role: 'guardian', scope: family };
}

export function harness(path = ':memory:') {
  const store = new Store(path);
  const service = new CareService(store);
  let next = 0;
  function submit(kind: string, data: Record<string, unknown>, offset = 0, actor: Principal = director, cmd?: string) {
    return service.submit({ id: cmd ?? 'action-' + ++next, kind, data, actor, minute: base + offset });
  }
  function family(familyId: string, priority = 'standard', grade = 4, support = 'general') {
    submit('register-family', { familyId, district: 'north', guardian: 'guard-' + familyId, priority });
    submit('register-child', { childId: 'child-' + familyId, familyId, grade, support });
  }
  function slot(sessionId: string, extra: Record<string, unknown> = {}, offset = 0) {
    submit('make-session', {
      sessionId, siteId: 'riverside', policyId: 'winter', day: date, mode: 'ice',
      start: 600, end: 660, minGrade: 2, maxGrade: 8, capacity: 3, protectedSeats: 1,
      creditCost: 2, bookingOpen: base + 100, bookingClose: base + 550,
      ...extra
    }, offset);
    submit('publish-session', { sessionId, revision: 1 }, offset, desk);
  }
  return { store, service, submit, family, slot };
}

export function setup(path?: string, policy: Record<string, unknown> = {}) {
  const h = harness(path);
  h.submit('register-policy', {
    policyId: 'winter', district: 'north', fromDay: date, toDay: '2027-01-20',
    familyLimit: 2, creditLimit: 4, releaseAhead: 30, grace: 10,
    ...policy
  });
  for (const siteId of ['riverside', 'hill', 'gym']) {
    h.submit('register-site', {
      siteId, name: siteId, district: 'north', provider: 'staff', accessible: siteId !== 'gym'
    }, 0, desk);
  }
  return h;
}

export function requestData(family: string, sessionId = 'ice', bookingId = 'book-' + family) {
  return { bookingId, sessionId, childId: 'child-' + family };
}
