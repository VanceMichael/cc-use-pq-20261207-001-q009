export type Role = 'director' | 'desk' | 'provider' | 'guardian';

export interface Principal {
  id: string;
  role: Role;
  scope: string;
}

export interface Family {
  id: string;
  district: string;
  guardian: string;
  priority: 'standard' | 'assisted';
  active: boolean;
}

export interface Child {
  id: string;
  familyId: string;
  grade: number;
  support: 'general' | 'assisted';
  active: boolean;
}

export interface Site {
  id: string;
  district: string;
  name: string;
  provider: string;
  accessible: boolean;
  active: boolean;
}

export interface Policy {
  id: string;
  district: string;
  fromDay: string;
  toDay: string;
  familyLimit: number;
  creditLimit: number;
  releaseAhead: number;
  grace: number;
}

export interface Session {
  id: string;
  siteId: string;
  policyId: string;
  mode: 'care' | 'ice';
  day: string;
  start: number;
  end: number;
  capacity: number;
  protectedSeats: number;
  minGrade: number;
  maxGrade: number;
  creditCost: number;
  bookingOpen: number;
  bookingClose: number;
  state: 'draft' | 'open' | 'closed' | 'cancelled' | 'settled';
  revision: number;
}

export interface Booking {
  id: string;
  childId: string;
  familyId: string;
  sessionId: string;
  status: 'waiting' | 'reserved' | 'cancelled' | 'attended' | 'no_show';
  createdAt: number;
  changedAt: number;
  sequence: number;
  revision: number;
  reason?: string;
}

export interface CreditEntry {
  familyId: string;
  policyId: string;
  bookingId: string;
  units: number;
  operation: 'hold' | 'release' | 'redeem' | 'restore';
  minute: number;
}

export interface Visit {
  bookingId: string;
  arrival: number;
  arrivalBy: string;
  departure?: number;
  departureBy?: string;
  correction?: string;
}

export interface Notice {
  id: string;
  familyId: string;
  bookingId: string;
  sessionId: string;
  kind: 'reserved' | 'waitlisted' | 'cancelled' | 'moved' | 'attendance_corrected';
  minute: number;
  revision: number;
  readAt?: number;
}

export interface Settlement {
  sessionId: string;
  minute: number;
  enrollment: number;
  attended: number;
  missed: number;
  released: number;
  creditUsed: number;
  revision: number;
}

export interface Change {
  commandId: string;
  kind: string;
  minute: number;
  actor: string;
  scope: string;
  target: string;
  result: unknown;
}

export interface State {
  families: Record<string, Family>;
  children: Record<string, Child>;
  sites: Record<string, Site>;
  policies: Record<string, Policy>;
  sessions: Record<string, Session>;
  bookings: Record<string, Booking>;
  visits: Record<string, Visit>;
  notices: Record<string, Notice>;
  settlements: Record<string, Settlement>;
  credits: CreditEntry[];
  sequence: number;
  minute: number;
}

export function startingState(): State {
  return {
    families: {},
    children: {},
    sites: {},
    policies: {},
    sessions: {},
    bookings: {},
    visits: {},
    notices: {},
    settlements: {},
    credits: [],
    sequence: 0,
    minute: 0
  };
}

export function nextSequence(state: State): number {
  state.sequence += 1;
  return state.sequence;
}

export interface Command {
  id: string;
  actor: Principal;
  kind: string;
  minute: number;
  data: Record<string, unknown>;
}

export interface Decision {
  target: string;
  value: unknown;
}

export function result(target: string, value: unknown): Decision {
  return { target, value };
}
