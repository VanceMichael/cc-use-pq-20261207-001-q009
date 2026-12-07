import type { Command, Decision, State } from './foundation/model.js';
import { directorOnly, parsePrincipal } from './foundation/permissions.js';
import { fields, id, integer, object, requireRule } from './foundation/validation.js';
import type { Store } from './foundation/store.js';
import { registerChild, registerFamily, registerPolicy, registerSite, suspendChild } from './operations/registry.js';
import { makeSession, publishSession } from './operations/schedule.js';
import {
  applyClose, applyResize, cancelBooking, cancelSession, moveBooking, refreshDistrict, requestBooking
} from './admissions/bookings.js';
import { acknowledge } from './admissions/notices.js';
import { arrive, correctVisit, depart } from './attendance/visits.js';
import { intakeRoster, releaseRosterEntry } from './operations/intake.js';
import { settle } from './attendance/settlement.js';

type Operation = (state: State, command: Command) => Decision;

const operations = new Map<string, Operation>([
  ['intake-roster', intakeRoster],
  ['release-roster-entry', releaseRosterEntry],
  ['register-family', registerFamily],
  ['register-child', registerChild],
  ['register-site', registerSite],
  ['register-policy', registerPolicy],
  ['suspend-child', suspendChild],
  ['make-session', makeSession],
  ['publish-session', publishSession],
  ['resize-session', applyResize],
  ['close-session', applyClose],
  ['cancel-session', cancelSession],
  ['request-booking', requestBooking],
  ['cancel-booking', cancelBooking],
  ['move-booking', moveBooking],
  ['refresh-district', refreshDistrict],
  ['acknowledge', acknowledge],
  ['arrive', arrive],
  ['depart', depart],
  ['correct-visit', correctVisit],
  ['settle', settle]
]);

export class CareService {
  constructor(readonly store: Store) {}

  submit(input: unknown) {
    const envelope = object(input);
    fields(envelope, ['id', 'actor', 'kind', 'minute', 'data']);
    const kind = id(envelope.kind, '操作类型');
    const operation = operations.get(kind);
    requireRule(operation, 'unknown_operation', '没有该办理类型', 404);
    const command: Command = {
      id: id(envelope.id, '办理单号'),
      actor: parsePrincipal(envelope.actor),
      kind,
      minute: integer(envelope.minute, '办理时刻'),
      data: object(envelope.data)
    };
    return this.store.execute(command, (state) => operation(state, command));
  }

  audit(input: unknown, after: number, limit: number, scope?: string, kind?: string) {
    const principal = parsePrincipal(input);
    directorOnly(principal);
    return this.store.journal(after, limit, scope, kind);
  }
}
