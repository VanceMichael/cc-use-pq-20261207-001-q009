import type { Command, Decision, Session, State } from '../foundation/model.js';
import { result } from '../foundation/model.js';
import { districtAccess, sessionAccess, siteAccess } from '../foundation/permissions.js';
import {
  choice, day, dayStart, existing, fields, fresh, id, integer, intersects, requireRule, version
} from '../foundation/validation.js';

function verifySession(state: State, session: Session): void {
  const site = existing(state.sites, session.siteId, '服务点');
  const policy = existing(state.policies, session.policyId, '政策');
  requireRule(site.active, 'site_inactive', '服务点已经停用');
  requireRule(policy.district === site.district &&
    policy.fromDay <= session.day && policy.toDay >= session.day,
  'policy_mismatch', '场次所在地区和日期必须适用所选政策');
  requireRule(session.protectedSeats <= session.capacity,
    'protected_exceeds_capacity', '保护席不得超过总席位', 400);
  requireRule(site.accessible || session.protectedSeats === 0,
    'inaccessible_protected_seats', '无配套服务的场地不能开启保护席', 400);
  requireRule(session.minGrade <= session.maxGrade, 'grade_order', '年级范围倒置', 400);
  requireRule(session.bookingOpen < session.bookingClose && session.bookingClose <= session.start,
    'booking_window', '报名窗口须在开始前关闭', 400);
  requireRule(session.start < session.end && session.end <= dayStart(session.day) + 1440,
    'invalid_interval', '场次开始和结束须位于同一天且顺序正确', 400);
  requireRule(session.creditCost === 0 || (session.mode === 'ice' && session.creditCost <= policy.creditLimit),
    'invalid_credit_cost', '公益托管不扣点，体验项目须受政策点数约束', 400);

  const overlap = Object.values(state.sessions).some((other) =>
    other.id !== session.id && other.siteId === session.siteId && other.state !== 'cancelled' &&
    intersects(other.start, other.end, session.start, session.end)
  );
  requireRule(!overlap, 'site_overlap', '该服务点已有时间重叠的场次');
}

export function makeSession(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['sessionId', 'siteId', 'policyId', 'mode', 'day', 'start', 'end', 'capacity',
    'protectedSeats', 'minGrade', 'maxGrade', 'creditCost', 'bookingOpen', 'bookingClose']);
  const sessionId = id(data.sessionId, '场次编号');
  fresh(state.sessions, sessionId, '场次');
  const site = existing(state.sites, id(data.siteId, '服务点编号'), '服务点');
  siteAccess(command.actor, site);
  const date = day(data.day, '服务日');
  const begin = dayStart(date);
  const session: Session = {
    id: sessionId,
    siteId: site.id,
    policyId: id(data.policyId, '政策编号'),
    mode: choice(data.mode, '服务类型', ['care', 'ice']),
    day: date,
    start: begin + integer(data.start, '开始时刻', 0, 1439),
    end: begin + integer(data.end, '结束时刻', 1, 1440),
    capacity: integer(data.capacity, '总席位', 1, 300),
    protectedSeats: integer(data.protectedSeats, '保护席', 0, 300),
    minGrade: integer(data.minGrade, '最低年级', 1, 9),
    maxGrade: integer(data.maxGrade, '最高年级', 1, 9),
    creditCost: integer(data.creditCost, '兑换点数', 0, 100),
    bookingOpen: integer(data.bookingOpen, '报名开始'),
    bookingClose: integer(data.bookingClose, '报名截止'),
    state: 'draft',
    revision: 1
  };
  requireRule(session.bookingClose > command.minute, 'expired_session', '场次报名已到截止时间');
  verifySession(state, session);
  state.sessions[sessionId] = session;
  return result(sessionId, session);
}

export function publishSession(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['sessionId', 'revision']);
  const session = existing(state.sessions, id(data.sessionId, '场次编号'), '场次');
  const site = sessionAccess(state, command.actor, session);
  districtAccess(command.actor, site.district);
  version(data.revision, session.revision);
  requireRule(session.state === 'draft' && command.minute < session.bookingClose,
    'publish_window', '仅能发布尚未截止的草稿场次');
  verifySession(state, session);
  session.state = 'open';
  session.revision += 1;
  return result(session.id, session);
}

export function resizeSession(state: State, command: Command): Session {
  const data = command.data;
  fields(data, ['sessionId', 'revision', 'capacity', 'protectedSeats']);
  const session = existing(state.sessions, id(data.sessionId, '场次编号'), '场次');
  const site = sessionAccess(state, command.actor, session);
  districtAccess(command.actor, site.district);
  version(data.revision, session.revision);
  requireRule(['draft', 'open'].includes(session.state) && command.minute < session.bookingClose,
    'resize_window', '报名结束后不能再调整名额');
  const capacity = integer(data.capacity, '总席位', 1, 300);
  const protectedSeats = integer(data.protectedSeats, '保护席', 0, capacity);
  const reserved = Object.values(state.bookings).filter((booking) =>
    booking.sessionId === session.id && booking.status === 'reserved');
  requireRule(reserved.length <= capacity, 'seat_commitment', '不能移除已确认的席位');
  const ordinary = reserved.filter((booking) => state.families[booking.familyId].priority === 'standard').length;
  const policy = state.policies[session.policyId];
  requireRule(command.minute >= session.bookingClose - policy.releaseAhead || ordinary <= capacity - protectedSeats,
    'protected_commitment', '调整将挤占已确认的普通席位');
  session.capacity = capacity;
  session.protectedSeats = protectedSeats;
  verifySession(state, session);
  session.revision += 1;
  return session;
}

export function confirmClose(state: State, command: Command): Session {
  const data = command.data;
  fields(data, ['sessionId', 'revision']);
  const session = existing(state.sessions, id(data.sessionId, '场次编号'), '场次');
  sessionAccess(state, command.actor, session);
  version(data.revision, session.revision);
  requireRule(session.state === 'open' && command.minute >= session.bookingClose,
    'close_window', '只能结束已到报名截止的开放场次');
  session.state = 'closed';
  session.revision += 1;
  return session;
}

export function beginCancellation(state: State, command: Command): Session {
  const data = command.data;
  fields(data, ['sessionId', 'revision', 'reason']);
  const session = existing(state.sessions, id(data.sessionId, '场次编号'), '场次');
  const site = sessionAccess(state, command.actor, session);
  districtAccess(command.actor, site.district);
  version(data.revision, session.revision);
  requireRule(['draft', 'open', 'closed'].includes(session.state) && command.minute < session.start,
    'cancel_window', '仅能撤销尚未开始的场次');
  requireRule(!Object.values(state.visits).some((visit) => state.bookings[visit.bookingId].sessionId === session.id),
    'site_has_arrivals', '已有到场学生，请先处理现场记录');
  session.state = 'cancelled';
  session.revision += 1;
  return session;
}
