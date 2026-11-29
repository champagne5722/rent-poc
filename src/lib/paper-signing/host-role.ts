import type { ContractType } from '../labels';
import { paperHostRoleOfRule, type PaperHostRole } from '../signature-routing';
import { evaluateRouting } from '../signature-routing/seats';

// 紙本簽署的主辦方席位（MIL-249）。「誰是對方」的唯一來源是簽章分流規則表的 `hostRole` 欄位（signature-routing/rules.ts）。
// 伺服端由合約的類型與分流條件決定，請求本文裡沒有任何欄位能指定：業者不能藉由傳 host_role 把自己的席位說成對方，
// 或把對方說成自己（那會讓對方確認被略過，合約不經對方確認就完成）。

export type PaperHostRoleResult = { ok: true; hostRole: PaperHostRole } | { ok: false; reason: string };

export function paperHostRoleOf(contractType: ContractType, fields: { routing?: unknown }): PaperHostRoleResult {
  const evaluation = evaluateRouting(fields.routing, contractType);
  if (!evaluation.ok) return { ok: false, reason: evaluation.reason };
  const hostRole = paperHostRoleOfRule(evaluation.plan.baseRuleId);
  if (hostRole === undefined) return { ok: false, reason: '這個文件類型不支援紙本簽署' };
  return { ok: true, hostRole };
}
