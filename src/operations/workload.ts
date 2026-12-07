import type { Principal, State } from '../foundation/model.js';
import { siteAccess } from '../foundation/permissions.js';
import { dayStart, existing, requireRule } from '../foundation/validation.js';
import { bookingsFor, waitlist } from '../admissions/queue.js';

interface SessionLoad {
  sessionId: string;
  start: number;
  end: number;
  state: string;
  capacity: number;
  reserved: number;
  waiting: number;
  assisted: number;
  checkedIn: number;
  pendingPickup: number;
  checkedOut: number;
  pendingSettlement: boolean;
}

export function siteWorkload(state: State, actor: Principal, siteId: string, day: string) {
  const site = existing(state.sites, siteId, '服务点');
  siteAccess(actor, site);
  const sessions = Object.values(state.sessions).filter((session) =>
    session.siteId === siteId && session.day === day &&
    (session.state === 'open' || session.state === 'closed' || session.state === 'settled'));
  const output: SessionLoad[] = [];
  for (const session of sessions) {
    const reservations = bookingsFor(state, session.id).filter((booking) =>
      ['reserved', 'attended', 'no_show'].includes(booking.status));
    const row: SessionLoad = {
      sessionId: session.id,
      start: session.start,
      end: session.end,
      state: session.state,
      capacity: session.capacity,
      reserved: reservations.length,
      waiting: waitlist(state, session.id).length,
      assisted: 0,
      checkedIn: 0,
      pendingPickup: 0,
      checkedOut: 0,
      pendingSettlement: session.state === 'closed' && state.minute >= session.end
    };
    for (const booking of reservations) {
      const visit = state.visits[booking.id];
      if (state.children[booking.childId].support === 'assisted') {
        row.assisted += 1;
      }
      if (visit) {
        row.checkedIn += 1;
        if (visit.departure === undefined) {
          row.pendingPickup += 1;
        } else {
          row.checkedOut += 1;
        }
      }
    }
    output.push(row);
  }
  return {
    siteId,
    day,
    minute: state.minute,
    sessions: output.sort((a, b) => a.start - b.start || a.sessionId.localeCompare(b.sessionId))
  };
}

interface HourLoad {
  start: number;
  end: number;
  arrivals: number;
  departures: number;
  concurrent: number;
  peak: number;
}

interface VisitEvent {
  minute: number;
  delta: -1 | 1;
}

export function siteTraffic(state: State, actor: Principal, siteId: string, day: string, hours: number) {
  const site = existing(state.sites, siteId, '服务点');
  siteAccess(actor, site);
  requireRule(hours >= 1 && hours <= 24 && 24 % hours === 0,
    'invalid_interval', '统计粒度须整除 24 小时', 400);
  const start = dayStart(day);
  const end = start + 1440;
  const events: VisitEvent[] = [];
  let initial = 0;
  for (const visit of Object.values(state.visits)) {
    const session = state.sessions[state.bookings[visit.bookingId].sessionId];
    if (session.siteId !== siteId) {
      continue;
    }
    if (visit.arrival < start && (visit.departure === undefined || visit.departure >= start)) {
      initial += 1;
    }
    if (visit.arrival >= start && visit.arrival < end) {
      events.push({ minute: visit.arrival, delta: 1 });
    }
    if (visit.departure !== undefined && visit.departure >= start && visit.departure < end) {
      events.push({ minute: visit.departure, delta: -1 });
    }
  }
  events.sort((a, b) => a.minute - b.minute);
  const intervals: HourLoad[] = [];
  let position = 0;
  let concurrent = initial;
  for (let cursor = start; cursor < end; cursor += hours * 60) {
    const cutoff = cursor + hours * 60;
    const interval: HourLoad = {
      start: cursor, end: cutoff, arrivals: 0, departures: 0, concurrent, peak: concurrent
    };
    while (position < events.length && events[position].minute < cutoff) {
      const at = events[position].minute;
      let delta = 0;
      while (position < events.length && events[position].minute === at) {
        const event = events[position++];
        delta += event.delta;
        if (event.delta === 1) {
          interval.arrivals += 1;
        } else {
          interval.departures += 1;
        }
      }
      concurrent += delta;
      interval.peak = Math.max(interval.peak, concurrent);
    }
    interval.concurrent = concurrent;
    intervals.push(interval);
  }
  return { siteId, day, initial, intervals };
}
