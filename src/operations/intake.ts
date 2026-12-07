import type { Command, Decision, State } from '../foundation/model.js';
import { result } from '../foundation/model.js';
import { districtAccess } from '../foundation/permissions.js';
import { existing, fields, id, object, requireRule } from '../foundation/validation.js';
import { registerChild, registerFamily } from './registry.js';

interface FamilyIntake {
  profile: Record<string, unknown>;
  children: Record<string, unknown>[];
}

function readRows(input: unknown): FamilyIntake[] {
  requireRule(Array.isArray(input) && input.length > 0 && input.length <= 100,
    'intake_size', '每份名册须含 1 至 100 户家庭', 400);
  return input.map((row) => {
    const envelope = object(row);
    fields(envelope, ['profile', 'children']);
    const profile = object(envelope.profile);
    fields(profile, ['familyId', 'guardian', 'priority']);
    requireRule(Array.isArray(envelope.children) && envelope.children.length >= 1 &&
      envelope.children.length <= 8, 'intake_children', '每户须提供 1 至 8 位学生', 400);
    const children = envelope.children.map((value) => {
      const child = object(value);
      fields(child, ['childId', 'grade', 'support']);
      return child;
    });
    return { profile, children };
  });
}

export function intakeRoster(state: State, command: Command): Decision {
  fields(command.data, ['district', 'families']);
  const district = id(command.data.district, '地区');
  districtAccess(command.actor, district);
  const rows = readRows(command.data.families);
  const familyIds: string[] = [];
  const childIds: string[] = [];
  for (const row of rows) {
    const familyId = id(row.profile.familyId, '家庭编号');
    registerFamily(state, { ...command, data: { ...row.profile, district } });
    familyIds.push(familyId);
    for (const child of row.children) {
      const childId = id(child.childId, '学生编号');
      registerChild(state, { ...command, data: { ...child, familyId } });
      childIds.push(childId);
    }
  }
  return result(district, { district, families: familyIds, children: childIds });
}

export function releaseRosterEntry(state: State, command: Command): Decision {
  fields(command.data, ['childId']);
  const childId = id(command.data.childId, '学生编号');
  const child = existing(state.children, childId, '学生');
  const family = existing(state.families, child.familyId, '家庭');
  districtAccess(command.actor, family.district);
  requireRule(!child.active && family.active, 'inactive_family', '只有有效家庭的停用学生可恢复报名');
  child.active = true;
  return result(child.id, { child });
}
