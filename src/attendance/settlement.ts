import type { Command, Decision, Settlement, State } from '../foundation/model.js';
import { result } from '../foundation/model.js';
import { districtAccess, sessionAccess } from '../foundation/permissions.js';
import { existing, fields, id, requireRule, version } from '../foundation/validation.js';
import { releaseCredit, redeemCredit } from '../admissions/credits.js';
import { bookingsFor, changeBooking, promoteDistrict } from '../admissions/queue.js';

export function settle(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['sessionId', 'revision']);
  const session = existing(state.sessions, id(data.sessionId, '场次编号'), '场次');
  const site = sessionAccess(state, command.actor, session);
  districtAccess(command.actor, site.district);
  version(data.revision, session.revision);
  requireRule(session.state === 'closed' && command.minute >= session.end,
    'settlement_window', '场次结束且报名关闭后才能结算');
  const enrolled = bookingsFor(state, session.id).filter((booking) => booking.status === 'reserved');
  const remaining = enrolled.filter((booking) => {
    const visit = state.visits[booking.id];
    return visit && visit.departure === undefined;
  });
  requireRule(remaining.length === 0, 'outstanding_pickups',
    '仍有未离场学生，不能结算：' + remaining.map((booking) => booking.childId).join('、'));
  const settlement: Settlement = {
    sessionId: session.id,
    minute: command.minute,
    enrollment: enrolled.length,
    attended: 0,
    missed: 0,
    released: 0,
    creditUsed: 0,
    revision: 1
  };
  for (const booking of enrolled) {
    if (state.visits[booking.id]) {
      settlement.attended += 1;
      settlement.creditUsed += redeemCredit(state, booking, session, command.minute);
      changeBooking(booking, 'attended', command.minute);
    } else {
      settlement.missed += 1;
      settlement.released += releaseCredit(state, booking, session, command.minute);
      changeBooking(booking, 'no_show', command.minute, '报名有效但未签到');
    }
  }
  state.settlements[session.id] = settlement;
  session.state = 'settled';
  session.revision += 1;
  const promoted = promoteDistrict(state, site.district, command.minute);
  return result(session.id, { session, settlement, promoted });
}
