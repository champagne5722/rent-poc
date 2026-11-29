// 紙本簽署業者端的動作（MIL-249，spec MIL-207）。上傳掃描檔、讀確認狀態、重發與作廢確認連結。
// 只有主辦組織的 admin 與 staff：沒有案件關係，所以案件的屋主、承租人、包租業者、委託人、經紀業者、執業人員都不能。
// 讀確認狀態也限 admin 與 staff（viewer 不行）：狀態含對方的姓名與確認時間，業者端的畫面才有。
// 別的組織、案件的其他成員與不存在的合約，route 回同一個 404（forbiddenResponse）。
// 紙本的「送出」不在這裡：它與線上送簽共用同一個入口，走 `contract.draft_send`。撤回走 `contract.void`。
// 上傳、重發與作廢是寫入，案件必須在簽署中（紙本任務在簽署中才有確認連結）。route 用 authorizeIgnoringState 取得角色與關係的判斷，
// 再自己回 409 與固定的錯誤碼，讓畫面能說明原因。委託終止後凍結（MIL-245）：代管租賃案件的寫入照常被擋，這幾個動作不在例外清單。
import { ALL_STATES, WRITE_ROLES, type CaseActionRule } from './rules';
import type { CaseState } from '../../cases';

function paperSigningRule(effect: 'read' | 'write', states: readonly CaseState[]): CaseActionRule {
  return {
    scope: 'case',
    effect,
    states,
    hostRoles: {
      lease_self_managed: WRITE_ROLES,
      master_lease: WRITE_ROLES,
      lease_managed: WRITE_ROLES,
      sublease: WRITE_ROLES,
      management: WRITE_ROLES,
    },
    // 沒有案件關係：屋主、承租人與其他成員不能
    relations: {},
    onBehalfScope: null,
    // 沒有 uncased：還沒歸屬案件的合約沒有紙本簽署
  };
}

export const paperSigningActions = {
  // 讀每位對方席位的確認狀態，也在這裡補送卡住的事件。所有案件狀態都可讀（結案後仍要能查）
  'contract.paper_status': paperSigningRule('read', ALL_STATES),
  // 上傳掃描檔並發出確認連結。一個紙本任務只能上傳一次
  'contract.paper_upload': paperSigningRule('write', ['signing']),
  // 重發或作廢一個席位的確認連結
  'contract.paper_link': paperSigningRule('write', ['signing']),
} as const satisfies Record<string, CaseActionRule>;
