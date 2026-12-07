import type { Booking, Session, State } from '../foundation/model.js';
import { canAfford, reserveCredit } from './credits.js';
import { applicant, bookingWindow, commitmentProblem, entryProblem } from './eligibility.js';
import { notify } from './notices.js';

export function bookingsFor(state: State, sessionId: string): Booking[] {
  return Object.values(state.bookings).filter((booking) => booking.sessionId === sessionId);
}

export function seatCounts(state: State, session: Session) {
  const occupied = bookingsFor(state, session.id).filter((booking) =>
    booking.status === 'reserved' || booking.status === 'attended');
  const standard = occupied.filter((booking) => state.families[booking.familyId].priority === 'standard').length;
  return { occupied: occupied.length, standard };
}

export function seatAvailable(state: State, booking: Booking, session: Session, minute: number): boolean {
  const count = seatCounts(state, session);
  if (count.occupied >= session.capacity) {
    return false;
  }
  const policy = state.policies[session.policyId];
  if (state.families[booking.familyId].priority === 'assisted' ||
    minute >= session.bookingClose - policy.releaseAhead) {
    return true;
  }
  return count.standard < session.capacity - session.protectedSeats;
}

export function waitReason(state: State, booking: Booking, session: Session, minute: number): string | undefined {
  return entryProblem(applicant(state, booking.childId, session), session) ??
    commitmentProblem(state, booking, session) ??
    (canAfford(state, booking, session) ? undefined : 'insufficient_credit') ??
    (seatAvailable(state, booking, session, minute) ? undefined : 'seat_unavailable');
}

export function waitlist(state: State, sessionId: string): Booking[] {
  return bookingsFor(state, sessionId).filter((booking) => booking.status === 'waiting')
    .sort((a, b) => a.sequence - b.sequence);
}

export function changeBooking(booking: Booking, status: Booking['status'], minute: number, reason?: string): void {
  booking.status = status;
  booking.changedAt = minute;
  booking.revision += 1;
  if (reason === undefined) {
    delete booking.reason;
  } else {
    booking.reason = reason;
  }
}

export function occupy(state: State, booking: Booking, session: Session, minute: number): void {
  reserveCredit(state, booking, session, minute);
  changeBooking(booking, 'reserved', minute);
  notify(state, booking, 'reserved', minute);
}

export function promote(state: State, session: Session, minute: number): string[] {
  if (!bookingWindow(session, minute)) {
    return [];
  }
  const promoted: string[] = [];
  for (const booking of waitlist(state, session.id)) {
    const reason = waitReason(state, booking, session, minute);
    if (reason === undefined) {
      occupy(state, booking, session, minute);
      promoted.push(booking.id);
    }
  }
  return promoted;
}

export function promoteDistrict(state: State, district: string, minute: number): string[] {
  const active = Object.values(state.sessions)
    .filter((session) => state.sites[session.siteId].district === district && bookingWindow(session, minute))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  return active.flatMap((session) => promote(state, session, minute));
}
