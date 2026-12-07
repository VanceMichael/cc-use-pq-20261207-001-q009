import type { Family, Principal, Session, Site, State } from './model.js';
import { choice, existing, fields, id, object, requireRule } from './validation.js';

export function parsePrincipal(input: unknown): Principal {
  const value = object(input);
  fields(value, ['id', 'role', 'scope']);
  const role = choice(value.role, '角色', ['director', 'desk', 'provider', 'guardian']);
  const scope = id(value.scope, '管辖范围');
  requireRule(role !== 'director' || scope === 'all',
    'invalid_scope', '主管账号范围必须为 all', 400);
  return { id: id(value.id, '操作人'), role, scope };
}

export function districtAccess(actor: Principal, district: string): void {
  requireRule(actor.role === 'director' || (actor.role === 'desk' && actor.scope === district),
    'access_denied', '该账号无法办理此地区业务', 403);
}

export function familyAccess(actor: Principal, family: Family): void {
  const guardianMatches = actor.role === 'guardian' &&
    actor.scope === family.id && actor.id === family.guardian;
  const deskMatches = actor.role === 'desk' && actor.scope === family.district;
  requireRule(actor.role === 'director' || guardianMatches || deskMatches,
    'access_denied', '该账号无法办理此家庭业务', 403);
}

export function siteAccess(actor: Principal, site: Site): void {
  const providerMatches = actor.role === 'provider' &&
    actor.id === site.provider && actor.scope === site.id;
  const deskMatches = actor.role === 'desk' && actor.scope === site.district;
  requireRule(actor.role === 'director' || providerMatches || deskMatches,
    'access_denied', '该账号无法办理此服务点业务', 403);
}

export function sessionAccess(state: State, actor: Principal, session: Session): Site {
  const site = existing(state.sites, session.siteId, '服务点');
  siteAccess(actor, site);
  return site;
}

export function directorOnly(actor: Principal): void {
  requireRule(actor.role === 'director', 'access_denied', '需要平台主管授权', 403);
}

