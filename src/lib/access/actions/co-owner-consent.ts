// 共有人同意書的動作（MIL-227，spec 事實檔 docs/research/batch-consent-facts.md）。
// 同意書掛在合約上，但動作是組織層：誰能動由組織角色決定，合約是不是自己組織的、是不是租賃合約、是不是草稿，
// 由資料庫函式檢查（org.register_co_owner_consent 等）。不是自己組織的合約與不存在的合約，route 回同一個 404。
// 同意書含其他共有人的姓名與簽名，所以讀取也限 admin 與 staff，viewer 被拒。
import { WRITE_ROLES, type ActionRule } from './rules';

export const coOwnerConsentActions = {
  // 列出一份合約的同意書與狀態
  'co_owner_consent.read': { scope: 'org', effect: 'read', orgRoles: WRITE_ROLES },
  // 讀原檔。個資敏感，每次讀取寫稽核事件
  'co_owner_consent.read_file': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 同意或反對共有人同意書個資告知
  'co_owner_consent.consent_notice': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 下載平台的同意書範本（MIL-269）。範本沒有個人資料，權限與上傳相同
  'co_owner_consent.template': { scope: 'org', effect: 'read', orgRoles: WRITE_ROLES },
  // 上傳與撤下待核對的同意書
  'co_owner_consent.upload': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  'co_owner_consent.withdraw': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
} as const satisfies Record<string, ActionRule>;
