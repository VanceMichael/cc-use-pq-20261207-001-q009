import type { Principal, Session, State } from '../foundation/model.js';
import { districtAccess, familyAccess, sessionAccess } from '../foundation/permissions.js';
import { existing, requireRule } from '../foundation/validation.js';
import { creditBalance } from '../admissions/credits.js';
import { bookingsFor, seatCounts, waitlist, waitReason } from '../admissions/queue.js';

function publicSession(state: State, session: Session) {
  const site = state.sites[session.siteId];
  const counts = seatCounts(state, session);
  const heldForPriority = state.minute < session.bookingClose - state.policies[session.policyId].releaseAhead
    ? Math.max(0, session.protectedSeats - (counts.occupied - counts.standard)) : 0;
  const vacant = Math.max(0, session.capacity - counts.occupied);
  return {
    ...session,
    siteName: site.name,
    accessible: site.accessible,
    occupied: counts.occupied,
    vacant,
    generalVacant: Math.max(0, vacant - heldForPriority),
    waiting: waitlist(state, session.id).length
  };
}

export function calendar(state: State, actor: Principal, district: string, fromDay: string, toDay: string) {
  let siteId: string | undefined;
  let visibleDrafts = true;
  if (actor.role === 'guardian') {
    const family = existing(state.families, actor.scope, '家庭');
    familyAccess(actor, family);
    requireRule(family.district === district, 'access_denied', '只能查看所属地区服务', 403);
    visibleDrafts = false;
  } else if (actor.role === 'provider') {
    const site = existing(state.sites, actor.scope, '服务点');
    requireRule(site.provider === actor.id && site.district === district,
      'access_denied', '只能查看负责服务点的排期', 403);
    siteId = site.id;
  } else {
    districtAccess(actor, district);
  }
  requireRule(fromDay <= toDay, 'date_order', '查询结束日早于开始日', 400);
  return Object.values(state.sessions).filter((session) =>
    state.sites[session.siteId].district === district &&
    (!siteId || siteId === session.siteId) &&
    (visibleDrafts || session.state !== 'draft') &&
    session.day >= fromDay && session.day <= toDay
  ).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
    .map((session) => publicSession(state, session));
}

export function familyStatement(state: State, actor: Principal, familyId: string) {
  const family = existing(state.families, familyId, '家庭');
  familyAccess(actor, family);
  const credits = Object.values(state.policies).filter((policy) => policy.district === family.district)
    .sort((a, b) => a.fromDay.localeCompare(b.fromDay))
    .map((policy) => ({
      policyId: policy.id,
      fromDay: policy.fromDay,
      toDay: policy.toDay,
      ...creditBalance(state, family.id, policy)
    }));
  const bookings = Object.values(state.bookings).filter((booking) => booking.familyId === familyId)
    .sort((a, b) => state.sessions[a.sessionId].start - state.sessions[b.sessionId].start || a.sequence - b.sequence)
    .map((booking) => {
      const session = state.sessions[booking.sessionId];
      const visit = state.visits[booking.id];
      const position = booking.status === 'waiting'
        ? waitlist(state, session.id).findIndex((item) => item.id === booking.id) + 1 : null;
      return {
        ...booking,
        reason: booking.status === 'waiting'
          ? waitReason(state, booking, session, state.minute) ?? 'awaiting_refresh' : booking.reason,
        position,
        session: { id: session.id, day: session.day, start: session.start, end: session.end, state: session.state },
        visit: visit ? { arrival: visit.arrival, departure: visit.departure ?? null } : null
      };
    });
  return {
    familyId,
    minute: state.minute,
    bookings,
    credits,
    entries: state.credits.filter((entry) => entry.familyId === familyId)
  };
}

export function settlementReport(state: State, actor: Principal, sessionId: string) {
  const session = existing(state.sessions, sessionId, '场次');
  sessionAccess(state, actor, session);
  const summary = existing(state.settlements, session.id, '结算单');
  const entries = bookingsFor(state, session.id)
    .filter((booking) => booking.status === 'attended' || booking.status === 'no_show')
    .map((booking) => {
      const visit = state.visits[booking.id];
      const units = state.credits.filter((line) => line.bookingId === booking.id &&
        (line.operation === 'redeem' || line.operation === 'release'));
      return {
        bookingId: booking.id,
        childId: booking.childId,
        result: booking.status,
        arrived: visit?.arrival ?? null,
        departed: visit?.departure ?? null,
        redeemed: units.filter((line) => line.operation === 'redeem').reduce((sum, line) => sum + line.units, 0),
        returned: units.filter((line) => line.operation === 'release').reduce((sum, line) => sum + line.units, 0)
      };
    });
  return { summary, entries };
}

interface DailyBucket {
  offeredSeats: number;
  cancelledSessions: number;
  openSessions: number;
  settledSessions: number;
  attended: number;
  missed: number;
  redeemed: number;
  returned: number;
}

export function districtReport(state: State, actor: Principal, district: string, fromDay: string, toDay: string) {
  districtAccess(actor, district);
  requireRule(fromDay <= toDay, 'date_order', '查询结束日早于开始日', 400);
  const byDay = new Map<string, DailyBucket>();
  for (const session of Object.values(state.sessions)) {
    const site = state.sites[session.siteId];
    if (site.district !== district || session.day < fromDay || session.day > toDay || session.state === 'draft') {
      continue;
    }
    const target = byDay.get(session.day) ?? {
      offeredSeats: 0,
      cancelledSessions: 0,
      openSessions: 0,
      settledSessions: 0,
      attended: 0,
      missed: 0,
      redeemed: 0,
      returned: 0
    };
    byDay.set(session.day, target);
    if (session.state === 'cancelled') {
      target.cancelledSessions += 1;
      continue;
    }
    target.offeredSeats += session.capacity;
    const settlement = state.settlements[session.id];
    if (settlement) {
      target.settledSessions += 1;
      target.attended += settlement.attended;
      target.missed += settlement.missed;
      target.redeemed += settlement.creditUsed;
      target.returned += settlement.released;
    } else {
      target.openSessions += 1;
    }
  }
  return {
    district,
    fromDay,
    toDay,
    days: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([day, counts]) => ({ day, ...counts }))
  };
}
