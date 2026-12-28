import type { ContractType } from '../labels';
import { paperHostRoleOfRule, routeSignatures, routingFactsOf, type PaperHostRole } from '../signature-routing';
import type { RoutingFacts } from '../signature-routing/types';

// 紙本簽署的主辦方席位（MIL-249）。「誰是對方」的唯一來源是簽章分流規則表的 `hostRole` 欄位（signature-routing/rules.ts）。
// 伺服端由合約的類型與分流事實決定，請求本文裡沒有任何欄位能指定：主辦方不能藉由傳 host_role 把自己的席位說成對方，
// 或把對方說成自己（那會讓對方確認被略過，合約不經對方確認就完成）。
//
// 分流事實要用「今天照哪一種規則經手」的那一份（`loadContractRoutingFacts`，案件的 `coalesce(handled_as, business_type)`），
// 不用合約的欄位快照（#1594）：代管租賃案件在委託結束後由屋主經手，屋主就是出租人。照快照算會把屋主當成對方，
// 屋主上傳掃描檔之後還要點自己的確認連結，合約才完成。

export type PaperHostRoleResult = { ok: true; hostRole: PaperHostRole } | { ok: false; reason: string };

/** 由分流事實找主辦方的當事人席位。送簽前檢查與上傳共用。 */
export function paperHostRoleOfFacts(facts: RoutingFacts): PaperHostRoleResult {
  const route = routeSignatures(facts);
  if (route.kind === 'rejected') return { ok: false, reason: route.reason };
  if (route.kind !== 'sequence') return { ok: false, reason: '這個組合不送簽，由雙方確認' };
  const hostRole = paperHostRoleOfRule(route.plan.baseRuleId);
  if (hostRole === undefined) return { ok: false, reason: '這個文件類型不支援紙本簽署' };
  return { ok: true, hostRole };
}

/** 只看合約的欄位快照。沒有案件的合約與規則表的單元測試用；有案件的合約一律走 `paperHostRoleOfFacts`。 */
export function paperHostRoleOf(contractType: ContractType, fields: { routing?: unknown }): PaperHostRoleResult {
  const resolved = routingFactsOf(contractType, fields.routing);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  return paperHostRoleOfFacts(resolved.facts);
}
