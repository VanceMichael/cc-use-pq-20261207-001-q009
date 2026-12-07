import type { Booking, Command, Decision, Session, State } from '../foundation/model.js';
import { nextSequence, result } from '../foundation/model.js';
import { districtAccess, familyAccess, sessionAccess } from '../foundation/permissions.js';
import {
  existing, fields, fresh, id, requireRule, string, version
} from '../foundation/validation.js';
import { beginCancellation, confirmClose, resizeSession } from '../operations/schedule.js';
import { releaseCredit } from './credits.js';
import { applicant, bookingWindow, duplicateApplication, requireEligibility } from './eligibility.js';
import { notify } from './notices.js';
import { bookingsFor, changeBooking, occupy, promote, promoteDistrict, waitReason, waitlist } from './queue.js';

function requestFor(state: State, command: Command, session: Session, childId: string): Booking {
  const person = applicant(state, childId, session);
  familyAccess(command.actor, person.family);
  requireEligibility(person, session);
  requireRule(bookingWindow(session, command.minute), 'booking_closed', '该场次当前不接受报名');
  requireRule(!duplicateApplication(state, childId, session.id),
    'duplicate_application', '学生已在该场次登记预约或候补');
  const bookingId = id(command.data.bookingId, '预约编号');
  fresh(state.bookings, bookingId, '预约');
  return {
    id: bookingId,
    sessionId: session.id,
    familyId: person.family.id,
    childId,
    status: 'waiting',
    sequence: nextSequence(state),
    createdAt: command.minute,
    changedAt: command.minute,
    revision: 1
  };
}

export function requestBooking(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['bookingId', 'sessionId', 'childId']);
  const session = existing(state.sessions, id(data.sessionId, '场次编号'), '场次');
  const booking = requestFor(state, command, session, id(data.childId, '学生编号'));
  promote(state, session, command.minute);
  const reason = waitReason(state, booking, session, command.minute);
  state.bookings[booking.id] = booking;
  if (reason === undefined) {
    occupy(state, booking, session, command.minute);
  } else {
    booking.reason = reason;
    notify(state, booking, 'waitlisted', command.minute);
  }
  return result(booking.id, booking);
}

function remove(
  state: State, booking: Booking, session: Session, minute: number, reason: string,
  notice: 'cancelled' | 'moved' = 'cancelled'
): void {
  if (booking.status === 'reserved') {
    releaseCredit(state, booking, session, minute);
  }
  changeBooking(booking, 'cancelled', minute, reason);
  notify(state, booking, notice, minute);
}

function editableBooking(state: State, command: Command): { booking: Booking; session: Session } {
  const booking = existing(state.bookings, id(command.data.currentId, '原预约编号'), '预约');
  const family = existing(state.families, booking.familyId, '家庭');
  familyAccess(command.actor, family);
  version(command.data.revision, booking.revision);
  const session = existing(state.sessions, booking.sessionId, '场次');
  requireRule(['waiting', 'reserved'].includes(booking.status) && command.minute < session.start,
    'cancellation_closed', '只能撤销尚未开始的预约或候补');
  requireRule(!state.visits[booking.id], 'already_arrived', '现场已登记到场');
  return { booking, session };
}

export function cancelBooking(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['currentId', 'revision', 'reason']);
  const { booking, session } = editableBooking(state, command);
  const reason = string(data.reason, '撤销原因');
  remove(state, booking, session, command.minute, reason);
  const district = state.sites[session.siteId].district;
  const promoted = promoteDistrict(state, district, command.minute);
  return result(booking.id, { booking, promoted: command.actor.role === 'guardian' ? promoted.length : promoted });
}

export function moveBooking(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['currentId', 'revision', 'bookingId', 'sessionId']);
  const { booking, session } = editableBooking(state, command);
  requireRule(booking.status === 'reserved', 'not_reserved', '改约适用于已确认的预约');
  const destination = existing(state.sessions, id(data.sessionId, '新场次编号'), '场次');
  requireRule(destination.id !== session.id, 'same_session', '改约需选择另一个场次');
  const replacement = requestFor(state, command, destination, booking.childId);

  remove(state, booking, session, command.minute, '已改约至 ' + destination.id, 'moved');
  promote(state, destination, command.minute);
  const problem = waitReason(state, replacement, destination, command.minute);
  requireRule(!problem, problem ?? 'move_unavailable', '目标场次目前不能确认，原预约保持');
  state.bookings[replacement.id] = replacement;
  occupy(state, replacement, destination, command.minute);
  promoteDistrict(state, state.sites[session.siteId].district, command.minute);
  return result(replacement.id, { prior: booking, current: replacement });
}

export function applyResize(state: State, command: Command): Decision {
  const session = resizeSession(state, command);
  const promoted = promote(state, session, command.minute);
  return result(session.id, { session, promoted });
}

export function applyClose(state: State, command: Command): Decision {
  const session = confirmClose(state, command);
  const expired = waitlist(state, session.id);
  for (const booking of expired) {
    remove(state, booking, session, command.minute, '候补已截止');
  }
  return result(session.id, { session, expired: expired.map((booking) => booking.id) });
}

export function cancelSession(state: State, command: Command): Decision {
  const reason = string(command.data.reason, '撤场原因');
  const session = beginCancellation(state, command);
  const cancelled = bookingsFor(state, session.id)
    .filter((booking) => ['waiting', 'reserved'].includes(booking.status));
  for (const booking of cancelled) {
    remove(state, booking, session, command.minute, reason);
  }
  const promoted = promoteDistrict(state, state.sites[session.siteId].district, command.minute);
  return result(session.id, { session, cancelled: cancelled.map((booking) => booking.id), promoted });
}

export function refreshDistrict(state: State, command: Command): Decision {
  fields(command.data, ['district']);
  const district = id(command.data.district, '地区');
  districtAccess(command.actor, district);
  return result(district, { promoted: promoteDistrict(state, district, command.minute) });
}

export function roster(state: State, command: Pick<Command, 'actor'>, sessionId: string) {
  const session = existing(state.sessions, sessionId, '场次');
  sessionAccess(state, command.actor, session);
  const entries = bookingsFor(state, session.id)
    .filter((booking) => ['reserved', 'attended', 'no_show'].includes(booking.status))
    .sort((a, b) => a.sequence - b.sequence)
    .map((booking) => ({
      bookingId: booking.id,
      childId: booking.childId,
      grade: state.children[booking.childId].grade,
      support: state.children[booking.childId].support,
      status: booking.status,
      revision: booking.revision,
      visit: state.visits[booking.id] ?? null
    }));
  return { sessionRevision: session.revision, sessionId, entries };
}
