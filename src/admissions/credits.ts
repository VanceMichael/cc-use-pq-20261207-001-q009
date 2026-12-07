import type { Booking, CreditEntry, Policy, Session, State } from '../foundation/model.js';
import { existing, requireRule } from '../foundation/validation.js';

export interface CreditBalance {
  limit: number;
  held: number;
  spent: number;
  available: number;
}

function balanceOf(entries: CreditEntry[]): Omit<CreditBalance, 'limit' | 'available'> {
  let held = 0;
  let spent = 0;
  for (const entry of entries) {
    switch (entry.operation) {
      case 'hold':
        held += entry.units;
        break;
      case 'release':
        held -= entry.units;
        break;
      case 'redeem':
        held -= entry.units;
        spent += entry.units;
        break;
      case 'restore':
        spent -= entry.units;
        break;
    }
  }
  requireRule(held >= 0 && spent >= 0, 'credit_invariant', '体验账本出现负数', 500);
  return { held, spent };
}

export function creditBalance(state: State, familyId: string, policy: Policy): CreditBalance {
  const entries = state.credits.filter((entry) =>
    entry.familyId === familyId && entry.policyId === policy.id);
  const { held, spent } = balanceOf(entries);
  return { limit: policy.creditLimit, held, spent, available: policy.creditLimit - held - spent };
}

export function bookingUnits(state: State, bookingId: string) {
  return balanceOf(state.credits.filter((entry) => entry.bookingId === bookingId));
}

function append(
  state: State, booking: Booking, session: Session, units: number,
  operation: CreditEntry['operation'], minute: number
): void {
  if (units > 0) {
    state.credits.push({
      familyId: booking.familyId,
      policyId: session.policyId,
      bookingId: booking.id,
      units,
      operation,
      minute
    });
  }
}

export function canAfford(state: State, booking: Booking, session: Session): boolean {
  const policy = existing(state.policies, session.policyId, '体验政策');
  return creditBalance(state, booking.familyId, policy).available >= session.creditCost;
}

export function reserveCredit(state: State, booking: Booking, session: Session, minute: number): void {
  const { held, spent } = bookingUnits(state, booking.id);
  requireRule(held === 0 && spent === 0, 'credit_already_used', '该预约已占用或核销点数', 500);
  requireRule(canAfford(state, booking, session), 'credit_unavailable', '该家庭的体验点数不足');
  append(state, booking, session, session.creditCost, 'hold', minute);
}

export function releaseCredit(state: State, booking: Booking, session: Session, minute: number): number {
  const { held, spent } = bookingUnits(state, booking.id);
  requireRule(spent === 0 && held === session.creditCost,
    'credit_release_mismatch', '预约点数与释放记录不一致', 500);
  append(state, booking, session, held, 'release', minute);
  return held;
}

export function redeemCredit(state: State, booking: Booking, session: Session, minute: number): number {
  const { held, spent } = bookingUnits(state, booking.id);
  requireRule(spent === 0 && held === session.creditCost,
    'credit_redeem_mismatch', '预约点数与核销记录不一致', 500);
  append(state, booking, session, held, 'redeem', minute);
  return held;
}
