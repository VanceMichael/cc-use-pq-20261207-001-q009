import type { Booking, Command, Decision, Session, State, Visit } from '../foundation/model.js';
import { result } from '../foundation/model.js';
import { districtAccess, sessionAccess } from '../foundation/permissions.js';
import { existing, fields, id, integer, requireRule, string, version } from '../foundation/validation.js';
import { notify } from '../admissions/notices.js';

function deskEntry(state: State, command: Command): { booking: Booking; session: Session } {
  const booking = existing(state.bookings, id(command.data.bookingId, '预约编号'), '预约');
  const session = existing(state.sessions, booking.sessionId, '场次');
  sessionAccess(state, command.actor, session);
  version(command.data.revision, booking.revision);
  requireRule(session.state === 'closed' && booking.status === 'reserved',
    'visit_unavailable', '只有结束报名的有效预约可办理到离场');
  return { booking, session };
}

function checkArrivalTime(state: State, session: Session, minute: number): void {
  const policy = state.policies[session.policyId];
  requireRule(minute >= session.start && minute < session.end && minute <= session.start + policy.grace,
    'outside_arrival_window', '该时刻超出约定签到窗口');
}

function checkDepartureTime(session: Session, arrival: number, minute: number): void {
  requireRule(minute >= arrival && minute <= session.end + 120,
    'outside_departure_window', '离场须在签到后且不晚于场次结束两小时');
}

export function arrive(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['bookingId', 'revision']);
  const { booking, session } = deskEntry(state, command);
  checkArrivalTime(state, session, command.minute);
  requireRule(!state.visits[booking.id], 'visited', '学生已经签到');
  const visit: Visit = {
    bookingId: booking.id,
    arrival: command.minute,
    arrivalBy: command.actor.id
  };
  state.visits[booking.id] = visit;
  booking.revision += 1;
  booking.changedAt = command.minute;
  return result(booking.id, { visit, revision: booking.revision });
}

export function depart(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['bookingId', 'revision']);
  const { booking, session } = deskEntry(state, command);
  const visit = existing(state.visits, booking.id, '签到记录');
  requireRule(visit.departure === undefined, 'already_departed', '学生已经离场');
  checkDepartureTime(session, visit.arrival, command.minute);
  visit.departure = command.minute;
  visit.departureBy = command.actor.id;
  booking.revision += 1;
  booking.changedAt = command.minute;
  return result(booking.id, { visit, revision: booking.revision });
}

export function correctVisit(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['bookingId', 'revision', 'arrival', 'departure', 'reason']);
  const { booking, session } = deskEntry(state, command);
  districtAccess(command.actor, state.sites[session.siteId].district);
  const reason = string(data.reason, '更正原因');
  const arrival = integer(data.arrival, '实际签到时刻', session.start, command.minute);
  checkArrivalTime(state, session, arrival);
  const departure = data.departure === null
    ? undefined : integer(data.departure, '实际离场时刻', arrival, command.minute);
  if (departure !== undefined) {
    checkDepartureTime(session, arrival, departure);
  }
  const before = state.visits[booking.id];
  requireRule(!before || before.arrival !== arrival || before.departure !== departure,
    'unchanged_visit', '更正未改变到离场信息');
  const visit: Visit = {
    bookingId: booking.id,
    arrival,
    arrivalBy: command.actor.id,
    correction: reason
  };
  if (departure !== undefined) {
    visit.departure = departure;
    visit.departureBy = command.actor.id;
  }
  state.visits[booking.id] = visit;
  booking.revision += 1;
  booking.changedAt = command.minute;
  notify(state, booking, 'attendance_corrected', command.minute);
  return result(booking.id, { before: before ?? null, visit, revision: booking.revision });
}
