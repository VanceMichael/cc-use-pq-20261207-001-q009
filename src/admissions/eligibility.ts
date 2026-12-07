import type { Booking, Child, Family, Session, Site, State } from '../foundation/model.js';
import { existing, intersects, requireRule } from '../foundation/validation.js';

export interface Applicant {
  child: Child;
  family: Family;
  site: Site;
}

export function applicant(state: State, childId: string, session: Session): Applicant {
  const child = existing(state.children, childId, '学生');
  const family = existing(state.families, child.familyId, '家庭');
  const site = existing(state.sites, session.siteId, '服务点');
  return { child, family, site };
}

export function entryProblem({ child, family, site }: Applicant, session: Session): string | undefined {
  if (!family.active || !child.active || !site.active) {
    return 'inactive_applicant';
  }
  if (family.district !== site.district) {
    return 'different_district';
  }
  if (child.grade < session.minGrade || child.grade > session.maxGrade) {
    return 'grade_not_covered';
  }
  if (child.support === 'assisted' && !site.accessible) {
    return 'support_unavailable';
  }
  return undefined;
}

export function requireEligibility(person: Applicant, session: Session): void {
  const problem = entryProblem(person, session);
  requireRule(!problem, problem ?? 'ineligible', '该学生不符合场次的报名条件');
}

export function bookingWindow(session: Session, minute: number): boolean {
  return session.state === 'open' && session.bookingOpen <= minute && minute < session.bookingClose;
}

export function currentBookings(state: State, familyId: string, except?: string): Booking[] {
  return Object.values(state.bookings).filter((booking) =>
    booking.familyId === familyId && booking.id !== except &&
    (booking.status === 'reserved' || booking.status === 'attended'));
}

export function commitmentProblem(
  state: State, booking: Booking, session: Session
): 'schedule_conflict' | 'family_limit' | undefined {
  const current = currentBookings(state, booking.familyId, booking.id);
  if (current.some((other) => {
    const slot = state.sessions[other.sessionId];
    return other.childId === booking.childId && intersects(slot.start, slot.end, session.start, session.end);
  })) {
    return 'schedule_conflict';
  }

  const sameDay = current.filter((other) => state.sessions[other.sessionId].day === session.day);
  return sameDay.length >= state.policies[session.policyId].familyLimit ? 'family_limit' : undefined;
}

export function duplicateApplication(state: State, childId: string, sessionId: string): boolean {
  return Object.values(state.bookings).some((booking) =>
    booking.childId === childId && booking.sessionId === sessionId &&
    (booking.status === 'waiting' || booking.status === 'reserved' || booking.status === 'attended')
  );
}
