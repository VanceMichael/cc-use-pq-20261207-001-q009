import type { Command, Decision, State } from '../foundation/model.js';
import { result } from '../foundation/model.js';
import { directorOnly, districtAccess, familyAccess } from '../foundation/permissions.js';
import {
  boolean, choice, day, existing, fields, fresh, id, integer, requireRule, string
} from '../foundation/validation.js';

export function registerFamily(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['familyId', 'district', 'guardian', 'priority']);
  const district = id(data.district, '地区');
  districtAccess(command.actor, district);
  const familyId = id(data.familyId, '家庭编号');
  fresh(state.families, familyId, '家庭');
  const family = {
    id: familyId,
    district,
    guardian: id(data.guardian, '监护账号'),
    priority: choice(data.priority, '家庭类别', ['standard', 'assisted']),
    active: true
  };
  state.families[family.id] = family;
  return result(family.id, family);
}

export function registerChild(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['childId', 'familyId', 'grade', 'support']);
  const family = existing(state.families, id(data.familyId, '家庭编号'), '家庭');
  districtAccess(command.actor, family.district);
  requireRule(family.active, 'family_inactive', '该家庭不可新增学生档案');
  const childId = id(data.childId, '学生编号');
  fresh(state.children, childId, '学生');
  const child = {
    id: childId,
    familyId: family.id,
    grade: integer(data.grade, '年级', 1, 9),
    support: choice(data.support, '无障碍支持', ['general', 'assisted']),
    active: true
  };
  state.children[child.id] = child;
  return result(child.id, child);
}

export function registerSite(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['siteId', 'district', 'name', 'provider', 'accessible']);
  const district = id(data.district, '地区');
  districtAccess(command.actor, district);
  const siteId = id(data.siteId, '服务点编号');
  fresh(state.sites, siteId, '服务点');
  const site = {
    id: siteId,
    district,
    name: string(data.name, '服务点名称'),
    provider: id(data.provider, '运营账号'),
    accessible: boolean(data.accessible, '无障碍服务'),
    active: true
  };
  state.sites[siteId] = site;
  return result(siteId, site);
}

export function registerPolicy(state: State, command: Command): Decision {
  directorOnly(command.actor);
  const data = command.data;
  fields(data, ['policyId', 'district', 'fromDay', 'toDay', 'familyLimit', 'creditLimit',
    'releaseAhead', 'grace']);
  const policyId = id(data.policyId, '政策编号');
  fresh(state.policies, policyId, '政策');
  const fromDay = day(data.fromDay, '生效日');
  const toDay = day(data.toDay, '截止日');
  requireRule(toDay >= fromDay, 'date_order', '政策截止日早于生效日', 400);
  const policy = {
    id: policyId,
    district: id(data.district, '地区'),
    fromDay,
    toDay,
    familyLimit: integer(data.familyLimit, '同日预约上限', 1, 10),
    creditLimit: integer(data.creditLimit, '公益体验点数', 0, 100),
    releaseAhead: integer(data.releaseAhead, '释放保护席提前分钟', 1, 1440),
    grace: integer(data.grace, '最迟到场宽限分钟', 0, 120)
  };
  const overlaps = Object.values(state.policies).some((old) =>
    old.district === policy.district && old.fromDay <= policy.toDay && old.toDay >= policy.fromDay
  );
  requireRule(!overlaps, 'policy_overlap', '同一地区的政策时段不可交叠');
  state.policies[policyId] = policy;
  return result(policyId, policy);
}

export function suspendChild(state: State, command: Command): Decision {
  const data = command.data;
  fields(data, ['childId', 'reason']);
  const child = existing(state.children, id(data.childId, '学生编号'), '学生');
  const family = existing(state.families, child.familyId, '家庭');
  districtAccess(command.actor, family.district);
  const reason = string(data.reason, '停用原因');
  requireRule(child.active, 'child_inactive', '学生档案已停用');
  const active = Object.values(state.bookings).some((booking) =>
    booking.childId === child.id && ['reserved', 'waiting'].includes(booking.status));
  requireRule(!active, 'child_has_open_bookings', '请先完结该学生所有预约和候补');
  child.active = false;
  return result(child.id, { child, reason });
}

export function readFamily(state: State, command: Pick<Command, 'actor'>, familyId: string) {
  const family = existing(state.families, familyId, '家庭');
  familyAccess(command.actor, family);
  const children = Object.values(state.children)
    .filter((child) => child.familyId === familyId)
    .sort((left, right) => left.id.localeCompare(right.id));
  return { family, children };
}
