// decideAccess：權限判斷的純函式（ADR-0023 決議 6、7）。
// 沒有 I/O，不碰時鐘。事實由 authorize() 載入，見同目錄 README.md。

import { caseRuleVariantOf } from '../cases';
import {
  ACTIONS,
  TERMINAL_CASE_STATES,
  type ActionId,
  type CaseActionRule,
  type CaseVariant,
  type OrgActionRule,
} from './actions';
import { ENDING_ACTIONS_WITHOUT_SUCCESSOR, requiresValidMandate } from './mandate-freeze';
import type {
  AccessDecision,
  AccessDenyReason,
  AccessFacts,
  AccessVia,
  CaseAccessFacts,
  OnBehalfFacts,
} from './facts';

/** 案件層動作的兩條路徑。 */
type CasePath = Exclude<AccessVia, 'org_role'>;

const deny =(reason: AccessDenyReason): AccessDecision => ({ allowed: false, reason });

/**
 * 判斷目前身分能不能對案件（或組織）執行動作。
 *
 * 檢查順序：動作存在 → 是成員 → 動作授予這個成員 → viewer 寫入 → 組織角色 → 終態唯讀 → 委託有效 → 代操作條件 → 案件狀態。
 * 主辦組織與案件成員是兩條路徑，任一條通過就允許。都不通過時回傳第一條路徑的原因。
 */
export function decideAccess(facts: AccessFacts, action: ActionId): AccessDecision {
  if (!Object.hasOwn(ACTIONS, action)) return deny('unknown_action');
  const rule = ACTIONS[action];
  return rule.scope === 'org' ? decideOrgAction(facts, rule) : decideCaseAction(facts, rule, action);
}

function decideOrgAction(facts: AccessFacts, rule: OrgActionRule): AccessDecision {
  if (facts.orgRole === null) return deny('no_org_context');
  if (rule.effect === 'write' && facts.orgRole === 'viewer') return deny('viewer_read_only');
  if (!rule.orgRoles.includes(facts.orgRole)) return deny('role_not_allowed');
  return { allowed: true, via: 'org_role', onBehalf: false };
}

function variantOf(c: CaseAccessFacts): CaseVariant {
  return c.kind === 'lease' ? caseRuleVariantOf({ caseKind: c.caseKind, businessType: c.businessType }) : 'management';
}

function decideCaseAction(facts: AccessFacts, rule: CaseActionRule, action: ActionId): AccessDecision {
  const c = facts.caseFacts;
  if (c === null) return deny('no_case');
  if (!c.isHandlerOrgMember && c.relations.length === 0) return deny('not_a_member');

  const variant = variantOf(c);
  const paths: CasePath[] = [];
  if (c.isHandlerOrgMember && rule.hostRoles[variant] !== undefined) paths.push('host_org');
  const grantedRelations = rule.relations[variant] ?? [];
  if (c.relations.some((r) => grantedRelations.includes(r))) paths.push('case_relation');
  if (paths.length === 0) return deny('not_granted');

  let firstDenial: AccessDecision | null = null;
  for (const via of paths) {
    const decision = checkPath(facts, c, rule, action, variant, via);
    if (decision.allowed) return decision;
    firstDenial ??= decision;
  }
  return firstDenial as AccessDecision;
}

function checkPath(
  facts: AccessFacts,
  c: CaseAccessFacts,
  rule: CaseActionRule,
  action: ActionId,
  variant: CaseVariant,
  via: CasePath,
): AccessDecision {
  if (rule.effect === 'write' && facts.orgRole === 'viewer') return deny('viewer_read_only');

  if (via === 'host_org') {
    const roles = rule.hostRoles[variant] ?? [];
    if (facts.orgRole === null || !roles.includes(facts.orgRole)) return deny('role_not_allowed');
  }

  if (rule.effect === 'write' && TERMINAL_CASE_STATES.includes(c.state)) return deny('case_closed_read_only');
  // 凍結（MIL-245）：委託無效時，經手方對代管租賃案件的寫入動作全部拒絕，沒有屋主能接手時的例外見 mandate-freeze.ts。
  // 委託與代操作的條件必須排在案件狀態之前：不看案件狀態的操作（authorizeIgnoringState）把 state_not_allowed 當成通過，
  // 先回它就漏掉委託（#1676）、委託範圍與業者資格（#1693）
  const managed = via === 'host_org' && variant === 'lease_managed' && c.kind === 'lease' ? c : null;
  if (managed && requiresValidMandate(rule)) {
    const failure = checkMandateValid(managed.onBehalf);
    const endsWithoutSuccessor = managed.withoutSuccessor === true && ENDING_ACTIONS_WITHOUT_SUCCESSOR.has(action);
    if (failure !== null && !endsWithoutSuccessor) return deny(failure);
  }
  const onBehalf = managed !== null && rule.onBehalfScope !== null;
  if (onBehalf) {
    const failure = checkOnBehalf(managed.onBehalf, rule.onBehalfScope);
    if (failure !== null) return deny(failure);
  }
  if (!rule.states.includes(c.state)) return deny('state_not_allowed');
  return { allowed: true, via, onBehalf };
}

/** 凍結規則只問委託有沒有效：事實是 `null`（`registry.on_behalf_mandate` 回零列）就是無效。不查委託範圍與業者資格。 */
function checkMandateValid(facts: OnBehalfFacts | null): AccessDenyReason | null {
  if (facts === null) return 'no_mandate_link';
  if (!facts.mandateCaseActive) return 'mandate_not_active';
  return null;
}

/** 代操作四個條件（ADR-0023 決議 7）。依條件 1、2、3、4 的順序回傳第一個不成立的原因。 */
export function checkOnBehalf(
  facts: OnBehalfFacts | null,
  scope: NonNullable<CaseActionRule['onBehalfScope']>,
): AccessDenyReason | null {
  if (facts === null) return 'no_mandate_link';
  if (!facts.mandateCaseActive) return 'mandate_not_active';
  if (!facts.rentalUnitInMandate) return 'unit_not_in_mandate';
  if (!facts.mandateScopes.includes(scope)) return 'scope_not_covered';
  if (!facts.practiceEntityVerified) return 'practice_not_verified';
  if (!facts.hasSignableManager) return 'no_signable_manager';
  return null;
}
