// 代辦申請的業者端動作（MIL-258，ADR-0033）。申請跨業者與屋主兩個組織，沒有案件，所以都是組織層動作。
// 「這個組織是不是業者」「這份申請是不是這個組織的代辦申請」由資料庫函式檢查（migration 0090_proxy_requests），動作表只看組織角色。
// 建立代辦申請與管理確認連結（重發、作廢）只有業者組織的 admin 與 staff。viewer 被拒。
// 讀進度所有角色都能，與一般申請的 request.read 相同。進度只有四個階段，不含屋主有沒有開過連結。
// 代傳謄本沿用 request.attach_file，讀原檔沿用 request.read_file。
// 屋主端的公開入口（/api/proxy-confirm）沒有登入，不經 authorize。
import { ALL_ROLES, WRITE_ROLES, type ActionRule } from './rules';

export const proxyRequestActions = {
  // 建立代辦申請：代填物件資料，產生確認連結
  'proxy_request.create': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 管理確認連結：重發與作廢
  'proxy_request.link': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 讀代辦申請的進度
  'proxy_request.read': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
} as const satisfies Record<string, ActionRule>;
