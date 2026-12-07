import type { Booking, CreditEntry, Session, State } from '../foundation/model.js';

interface Finding {
  category: 'booking' | 'credit' | 'visit' | 'settlement' | 'notice' | 'seat';
  reference: string;
  issue: string;
}

type Recorder = (category: Finding['category'], reference: string, issue: string) => void;

interface Totals {
  held: number;
  spent: number;
  released: number;
}

function verifyBooking(state: State, booking: Booking, record: Recorder): void {
  const family = state.families[booking.familyId];
  const child = state.children[booking.childId];
  const session = state.sessions[booking.sessionId];
  if (!family || !child || child.familyId !== booking.familyId || !session) {
    record('booking', booking.id, '预约关联的家庭、学生或场次不存在');
    return;
  }
  const visit = state.visits[booking.id];
  if (visit) {
    if (!['reserved', 'attended'].includes(booking.status)) {
      record('visit', booking.id, '到离场记录关联了无效预约');
    }
    if (visit.arrival < session.start || visit.arrival >= session.end ||
      (visit.departure !== undefined && visit.departure < visit.arrival)) {
      record('visit', booking.id, '到离场时间关系不成立');
    }
  }
  if (booking.status === 'attended' && (!visit || visit.departure === undefined)) {
    record('visit', booking.id, '已到场结果缺少完整签到和离场记录');
  }
  if (session.state === 'settled' && ['waiting', 'reserved'].includes(booking.status)) {
    record('booking', booking.id, '已结算场次仍有未完结预约');
  }
  if (session.state === 'cancelled' && booking.status !== 'cancelled') {
    record('booking', booking.id, '已撤销场次仍保留有效预约');
  }
  if (session.state === 'closed' && booking.status === 'waiting') {
    record('booking', booking.id, '报名已结束但候补未关闭');
  }
}

function applyEntry(total: Totals, entry: CreditEntry): void {
  switch (entry.operation) {
    case 'hold':
      total.held += entry.units;
      break;
    case 'release':
      total.held -= entry.units;
      total.released += entry.units;
      break;
    case 'redeem':
      total.held -= entry.units;
      total.spent += entry.units;
      break;
    case 'restore':
      total.spent -= entry.units;
      break;
  }
}

function inspectCredits(state: State, record: Recorder): Map<string, Totals> {
  const perBooking = new Map<string, Totals>();
  const familyPolicy = new Map<string, Totals>();
  for (const entry of state.credits) {
    const booking = state.bookings[entry.bookingId];
    const session = booking ? state.sessions[booking.sessionId] : undefined;
    const policy = state.policies[entry.policyId];
    if (!booking || !session || !policy ||
      booking.familyId !== entry.familyId || session.policyId !== entry.policyId) {
      record('credit', entry.bookingId, '流水不匹配预约、家庭或政策');
      continue;
    }
    if (entry.units <= 0 || entry.units !== session.creditCost) {
      record('credit', entry.bookingId, '流水点数不匹配服务场次');
      continue;
    }
    const key = entry.familyId + '/' + entry.policyId;
    const share = familyPolicy.get(key) ?? { held: 0, spent: 0, released: 0 };
    const individual = perBooking.get(booking.id) ?? { held: 0, spent: 0, released: 0 };
    applyEntry(share, entry);
    applyEntry(individual, entry);
    familyPolicy.set(key, share);
    perBooking.set(booking.id, individual);
    if (individual.held < 0 || individual.spent < 0) {
      record('credit', booking.id, '核销或释放先于有效冻结');
    }
    if (share.held + share.spent > policy.creditLimit) {
      record('credit', key, '家庭的历史占用超出政策额度');
    }
  }
  for (const booking of Object.values(state.bookings)) {
    const session = state.sessions[booking.sessionId];
    if (!session) {
      continue;
    }
    const balance = perBooking.get(booking.id) ?? { held: 0, spent: 0 };
    const expectedHeld = booking.status === 'reserved' ? session.creditCost : 0;
    const expectedSpent = booking.status === 'attended' ? session.creditCost : 0;
    if (balance.held !== expectedHeld || balance.spent !== expectedSpent) {
      record('credit', booking.id, '流水余额不匹配预约结果');
    }
  }
  return perBooking;
}

function inspectSession(
  state: State,
  session: Session,
  bookings: Booking[],
  credit: Map<string, Totals>,
  record: Recorder
): void {
  const occupied = bookings.filter((booking) => booking.status === 'reserved' || booking.status === 'attended');
  if (occupied.length > session.capacity) {
    record('seat', session.id, '确认或已到场人数高于总席位');
  }
  const children = new Set<string>();
  for (const booking of occupied) {
    if (children.has(booking.childId)) {
      record('seat', session.id, '同一学生同时占用多个席位');
    }
    children.add(booking.childId);
  }
  const settlement = state.settlements[session.id];
  if (Boolean(settlement) !== (session.state === 'settled')) {
    record('settlement', session.id, '场次结算状态与结算单不对应');
    return;
  }
  if (!settlement) {
    return;
  }
  const arrived = bookings.filter((booking) => booking.status === 'attended');
  const missed = bookings.filter((booking) => booking.status === 'no_show');
  const spent = arrived.reduce((sum, booking) => sum + (credit.get(booking.id)?.spent ?? 0), 0);
  const released = missed.reduce((sum, booking) => sum + (credit.get(booking.id)?.released ?? 0), 0);
  if (arrived.length !== settlement.attended || missed.length !== settlement.missed ||
    arrived.length + missed.length !== settlement.enrollment) {
    record('settlement', session.id, '结算人数不匹配最终预约状态');
  }
  if (settlement.creditUsed !== spent || settlement.released !== released) {
    record('settlement', session.id, '结算点数不匹配体验账本');
  }
}

export function reconciliation(state: State) {
  const findings: Finding[] = [];
  const record: Recorder = (category, reference, issue) => findings.push({ category, reference, issue });
  const groups = new Map<string, Booking[]>();
  for (const booking of Object.values(state.bookings)) {
    verifyBooking(state, booking, record);
    const group = groups.get(booking.sessionId);
    if (group) {
      group.push(booking);
    } else {
      groups.set(booking.sessionId, [booking]);
    }
  }
  const credits = inspectCredits(state, record);
  for (const session of Object.values(state.sessions)) {
    inspectSession(state, session, groups.get(session.id) ?? [], credits, record);
  }
  for (const notice of Object.values(state.notices)) {
    const booking = state.bookings[notice.bookingId];
    if (!booking || notice.familyId !== booking.familyId || notice.sessionId !== booking.sessionId ||
      notice.revision > booking.revision || (notice.readAt !== undefined && notice.readAt < notice.minute)) {
      record('notice', notice.id, '通知的预约关联、版本或送达时间不一致');
    }
  }
  for (const visit of Object.values(state.visits)) {
    if (!state.bookings[visit.bookingId]) {
      record('visit', visit.bookingId, '到离场记录缺少对应预约');
    }
  }
  for (const settlement of Object.values(state.settlements)) {
    if (!state.sessions[settlement.sessionId]) {
      record('settlement', settlement.sessionId, '结算记录缺少对应场次');
    }
  }
  return {
    minute: state.minute,
    sessions: Object.keys(state.sessions).length,
    bookings: Object.keys(state.bookings).length,
    visits: Object.keys(state.visits).length,
    creditEntries: state.credits.length,
    consistent: findings.length === 0,
    findings
  };
}
