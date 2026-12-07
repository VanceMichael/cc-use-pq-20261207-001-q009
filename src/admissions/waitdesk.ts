import type { Principal, State } from '../foundation/model.js';
import { districtAccess } from '../foundation/permissions.js';
import { existing } from '../foundation/validation.js';
import { bookingWindow } from './eligibility.js';
import { bookingsFor, seatCounts, waitlist, waitReason } from './queue.js';

export function waitDesk(state: State, actor: Principal, sessionId: string) {
  const session = existing(state.sessions, sessionId, '场次');
  const site = existing(state.sites, session.siteId, '服务点');
  districtAccess(actor, site.district);
  const policy = existing(state.policies, session.policyId, '政策');
  const counts = seatCounts(state, session);
  const protectedUntil = session.bookingClose - policy.releaseAhead;
  const remainingSeats = session.capacity - counts.occupied;
  const ordinarySeats = state.minute < protectedUntil
    ? Math.min(remainingSeats, session.capacity - session.protectedSeats - counts.standard)
    : remainingSeats;
  const active = bookingWindow(session, state.minute);
  const queue = waitlist(state, sessionId).map((booking, index) => {
    const family = state.families[booking.familyId];
    const child = state.children[booking.childId];
    const block = active ? waitReason(state, booking, session, state.minute) ?? null : 'outside_booking_window';
    return {
      position: index + 1,
      bookingId: booking.id,
      childId: child.id,
      familyId: family.id,
      priority: family.priority,
      support: child.support,
      receivedAt: booking.createdAt,
      revision: booking.revision,
      block
    };
  });
  const historical = bookingsFor(state, session.id).filter((booking) => booking.status === 'cancelled').length;
  return {
    sessionId,
    siteId: site.id,
    minute: state.minute,
    active,
    remainingSeats,
    ordinarySeats: Math.max(0, ordinarySeats),
    protectedUntil,
    cancelledApplications: historical,
    waiting: queue
  };
}
