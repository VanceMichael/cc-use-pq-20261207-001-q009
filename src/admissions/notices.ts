import type { Booking, Command, Decision, Notice, State } from '../foundation/model.js';
import { nextSequence, result } from '../foundation/model.js';
import { familyAccess } from '../foundation/permissions.js';
import { existing, fields, id, integer, requireRule } from '../foundation/validation.js';

export function notify(state: State, booking: Booking, kind: Notice['kind'], minute: number): Notice {
  const notice: Notice = {
    id: 'notice-' + nextSequence(state),
    bookingId: booking.id,
    familyId: booking.familyId,
    sessionId: booking.sessionId,
    kind,
    minute,
    revision: booking.revision
  };
  state.notices[notice.id] = notice;
  return notice;
}

export function readNotices(state: State, command: Pick<Command, 'actor'>, familyId: string, unread: boolean) {
  const family = existing(state.families, familyId, '家庭');
  familyAccess(command.actor, family);
  return Object.values(state.notices)
    .filter((notice) => notice.familyId === familyId && (!unread || notice.readAt === undefined))
    .sort((left, right) => Number(left.id.slice(7)) - Number(right.id.slice(7)));
}

export function acknowledge(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['familyId', 'through']);
  const family = existing(state.families, id(data.familyId, '家庭编号'), '家庭');
  familyAccess(command.actor, family);
  const through = integer(data.through, '通知序号', 1, state.sequence);
  const boundary = existing(state.notices, 'notice-' + through, '回执通知');
  requireRule(boundary.familyId === family.id, 'notice_scope', '回执通知不属于该家庭');
  const marked: string[] = [];
  for (const notice of readNotices(state, command, family.id, true)) {
    if (Number(notice.id.slice(7)) <= through) {
      notice.readAt = command.minute;
      marked.push(notice.id);
    }
  }
  return result(family.id, { marked });
}
