import type { Booking, Principal, Session, State } from '../foundation/model.js';
import { districtAccess } from '../foundation/permissions.js';
import { requireRule } from '../foundation/validation.js';
import { bookingsFor, waitReason, waitlist } from '../admissions/queue.js';

type DeskAction = 'publish_or_withdraw' | 'close_registration' | 'retry_waitlist' |
  'release_protection' | 'confirm_pickup' | 'settle';

interface Alert {
  sessionId: string;
  siteId: string;
  day: string;
  action: DeskAction;
  due: number;
  count: number;
}

interface QueueOverview {
  sessionId: string;
  total: number;
  reservable: number;
  reasons: Array<{ code: string; count: number }>;
}

function queueOverview(state: State, session: Session, minute: number): QueueOverview {
  const candidates = waitlist(state, session.id);
  const reasons = new Map<string, number>();
  let reservable = 0;
  for (const candidate of candidates) {
    const reason = waitReason(state, candidate, session, minute);
    if (reason === undefined) {
      reservable += 1;
    } else {
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }
  return {
    sessionId: session.id,
    total: candidates.length,
    reservable,
    reasons: [...reasons.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([code, count]) => ({ code, count }))
  };
}

function alert(session: Session, action: DeskAction, due: number, count: number): Alert {
  return { sessionId: session.id, siteId: session.siteId, day: session.day, action, due, count };
}

function checkOpen(state: State, session: Session, minute: number, horizon: number) {
  const queues = queueOverview(state, session, minute);
  const alerts: Alert[] = [];
  if (session.bookingClose <= horizon) {
    alerts.push(alert(session, 'close_registration', session.bookingClose, queues.total));
  }
  const release = Math.max(session.bookingOpen, session.bookingClose - state.policies[session.policyId].releaseAhead);
  if (minute >= session.bookingClose || queues.total === 0) {
    return { queues, alerts };
  }
  if (minute >= session.bookingOpen && queues.reservable > 0) {
    alerts.push(alert(session, 'retry_waitlist', minute, queues.reservable));
  } else if (session.protectedSeats > 0 && release > minute && release <= horizon) {
    const future = queueOverview(state, session, release);
    if (future.reservable > queues.reservable) {
      alerts.push(alert(session, 'release_protection', release, future.reservable - queues.reservable));
    }
  }
  return { queues, alerts };
}

function pendingPickups(state: State, booked: Booking[]): number {
  return booked.filter((booking) => {
    const visit = state.visits[booking.id];
    return visit && visit.departure === undefined;
  }).length;
}

export function dispatchBoard(
  state: State, actor: Principal, district: string, fromDay: string, toDay: string, lookahead: number
) {
  districtAccess(actor, district);
  requireRule(fromDay <= toDay, 'date_order', '查询结束日早于开始日', 400);
  const horizon = state.minute + lookahead;
  const alerts: Alert[] = [];
  const queues: QueueOverview[] = [];
  const sessions = Object.values(state.sessions).filter((session) =>
    state.sites[session.siteId].district === district && session.day >= fromDay && session.day <= toDay);
  for (const session of sessions) {
    switch (session.state) {
      case 'draft':
        if (session.bookingOpen <= horizon) {
          alerts.push(alert(session, 'publish_or_withdraw', session.bookingOpen, 1));
        }
        break;
      case 'open': {
        const current = checkOpen(state, session, state.minute, horizon);
        alerts.push(...current.alerts);
        if (current.queues.total > 0) {
          queues.push(current.queues);
        }
        break;
      }
      case 'closed': {
        if (session.end > horizon) {
          break;
        }
        const enrolled = bookingsFor(state, session.id);
        const pending = pendingPickups(state, enrolled);
        alerts.push(pending > 0
          ? alert(session, 'confirm_pickup', session.end, pending)
          : alert(session, 'settle', session.end, enrolled.filter((booking) => booking.status === 'reserved').length));
        break;
      }
      case 'settled':
      case 'cancelled':
        break;
    }
  }
  return {
    district,
    minute: state.minute,
    horizon,
    actions: alerts.sort((a, b) => a.due - b.due || a.sessionId.localeCompare(b.sessionId) ||
      a.action.localeCompare(b.action)),
    queues: queues.sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  };
}
