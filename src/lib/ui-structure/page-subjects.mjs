// 頁面的「主角」登記（#1424，G7）：每一頁在看或在處理的東西。
// 規則：同一個主角、同一種頁面（列表、詳情、建立）只能有一頁。第二頁讓 page-subjects.guard.test.ts 失敗。
// 依據：使用者 2026-12-24 的原話「我不要重複造輪子」「每次都要重寫不可能維護」。設計原則 3 見 docs/agents/practices.md。
//
// 登記以路由為鍵，放在這個獨立的檔，不改 route-registry.mjs 的列（#1392、#1394 正在改那個檔，分開放才不會合併衝突）。
// 路由的種類（kind）仍讀 route-registry.mjs。
//
// 新增頁面時：
//   1. 先看下面 SUBJECTS 與 PAGE_SUBJECTS，同一個主角已有同一種頁面就沿用那一頁，不新增第二頁。
//   2. 真的是新的主角，才在 SUBJECTS 加一筆（附一句說明），再在 PAGE_SUBJECTS 登記路由。
//   3. 確實必須有第二頁時，在 SUBJECT_EXCEPTIONS 登記例外，寫決策依據（ADR-編號或 #票號）。

/** 沒有主角的頁面（重導、找不到、登入與示範工具）寫這個值。其他種類的頁面不得用。 */
export const NO_SUBJECT = '（無主角）';

/** 主角清單。名稱用 GLOSSARY.md 的詞。 */
export const SUBJECTS = {
  待辦: '工作台：我的待辦與需要注意的事',
  案件: '一件案件的列表與詳情',
  契約文件: '一份契約文件（主約、補充合約）',
  契約附件: '契約的設備附件等附件',
  審核項目: '審核台的待審項目',
  所有權審核: '審核台的所有權審核',
  共有人同意書: '審核台的共有人同意書核對',
  詢問: '詢問',
  站內通知: '站內通知',
  收款帳戶: '收款帳戶',
  執業主體: '執業主體的登錄進度與送件',
  執業人員: '執業人員的證書',
  物件: '物件（資產）',
  登錄申請: '登錄申請',
  委託管理申請: '委託管理申請',
  代辦申請: '代辦申請',
  組織成員: '組織成員',
  資產總覽: '屋主端的資產總覽',
  設計系統: '設計系統展示站（營運者專用，不是業務畫面）',
  設計代幣: '展示站的設計代幣設定',
  元件示範: '展示站的元件說明',
  版型示範: '展示站的三種版型示範',
  組合示範: '展示站的應用組合示範',
};

/** 路由 → 主角。每個 route-registry.mjs 登記的路由都必須在這裡有一筆。 */
export const PAGE_SUBJECTS = {
  '/': '待辦',
  '/cases': '案件',
  '/cases/[id]': '案件',
  '/contracts': NO_SUBJECT,
  '/contracts/[id]': '契約文件',
  '/contracts/[id]/attachments/[annex]': '契約附件',
  '/contracts/[id]/edit': '契約文件',
  '/contracts/new': NO_SUBJECT,
  '/desk': '審核項目',
  '/desk/co-owner-consents/[id]': '共有人同意書',
  '/desk/items/[id]': '審核項目',
  '/desk/ownership/[id]': '所有權審核',
  '/inquiries': '詢問',
  '/inquiries/[id]': '詢問',
  '/notifications': '站內通知',
  '/payment-accounts': '收款帳戶',
  '/practice': '執業主體',
  '/practitioner': '執業人員',
  '/properties': '物件',
  '/properties/[id]': '物件',
  '/properties/new': '物件',
  '/registrations/[id]': '登錄申請',
  '/requests': '委託管理申請',
  '/requests/[id]': '委託管理申請',
  '/requests/new': '委託管理申請',
  '/requests/proxy/[id]': '代辦申請',
  '/requests/proxy/new': '代辦申請',
  '/settings/design-system': '設計系統',
  '/settings/design-system/tokens': '設計代幣',
  '/settings/design-system/components/[id]': '元件示範',
  '/settings/design-system/templates/single': '版型示範',
  '/settings/design-system/templates/list': '版型示範',
  '/settings/design-system/templates/info': '版型示範',
  '/settings/design-system/compositions/shell': '組合示範',
  '/settings/design-system/compositions/list': '組合示範',
  '/settings/design-system/prototypes/cases': '案件',
  '/settings/design-system/prototypes/cases/[id]': '案件',
  '/settings/design-system/prototypes/case-owner-view': '案件',
  '/settings/design-system/prototypes/documents/[id]': '契約文件',
  '/settings/design-system/prototypes/properties/new': '物件',
  '/settings/design-system/prototypes/[...path]': NO_SUBJECT,
  '/settings/members': '組織成員',
  '/owner': '資產總覽',
  '/owner/[...rest]': NO_SUBJECT,
  '/owner/cases/[id]': '案件',
  '/tenant': '案件',
  '/tenant/[...rest]': NO_SUBJECT,
  '/tenant/cases/[id]': '案件',
  '/login': NO_SUBJECT,
  '/confirm/[code]': NO_SUBJECT,
  '/proxy-confirm/[code]': NO_SUBJECT,
  '/sublease-consent/[code]': NO_SUBJECT,
  '/request/[code]': NO_SUBJECT,
  '/demo/mail': NO_SUBJECT,
  '/demo/otp': NO_SUBJECT,
  '/demo/sms': NO_SUBJECT,
  '/design': NO_SUBJECT,
};

/**
 * @typedef {{ match: string, basis: readonly string[], retiresWith?: number, note?: string }} SubjectException
 * match：路由，或路由的前綴（比對整段，`/tenant` 包含 `/tenant/cases/[id]`）。
 * basis：決策依據，`ADR-0100` 或 `#1426`，至少一筆，必須查得到。
 * retiresWith：這筆例外跟著哪一張票退場；票關閉後例外必須移除。
 */

/** 例外：同一個主角、同一種頁面確實必須有第二頁。每筆必須寫依據。 */
export const SUBJECT_EXCEPTIONS = /** @type {SubjectException[]} */ ([
  { match: '/tenant', basis: ['ADR-0100'], note: '承租人不登入後台，有自己的頁面' },
  { match: '/settings/design-system/prototypes', basis: ['ADR-0119'], note: '展示站的原型頁，假資料' },
  { match: '/owner/cases/[id]', basis: ['#1426'], retiresWith: 1426, note: '屋主舊的案件頁，退場後移除這筆例外' },
]);

/** kind 為這幾種的頁面沒有主角。 */
const NO_SUBJECT_KINDS = ['重導', '找不到', '其他'];

/** 頁面種類：列表、詳情、建立各一類，其他沿用 kind。 */
export function pageType(/** @type {string} */ kind) {
  return kind === '引導式建立' ? '建立' : kind;
}

const matches = (/** @type {SubjectException} */ e, /** @type {string} */ route) => route === e.match || route.startsWith(`${e.match}/`);

/**
 * 主角登記的問題。純函式。
 * @param {{ registry: readonly { route: string, kind: string }[], subjects: Record<string, string>, exceptions: readonly SubjectException[], subjectNames: readonly string[] }} input
 * @returns {string[]}
 */
export function subjectProblems({ registry, subjects, exceptions, subjectNames }) {
  const problems = [];
  const routes = new Set(registry.map((e) => e.route));
  const missing = registry.filter((e) => !(e.route in subjects)).map((e) => e.route);
  if (missing.length) problems.push(`這些頁面沒有登記主角：${missing.join('、')}。改法：在 src/lib/ui-structure/page-subjects.mjs 的 PAGE_SUBJECTS 加一筆（路由 → 主角）。先看 SUBJECTS 有沒有現成的主角；沒有頁面可看的頁面（重導、找不到、示範工具）寫 NO_SUBJECT。`);
  for (const r of Object.keys(subjects)) if (!routes.has(r)) problems.push(`PAGE_SUBJECTS 登記的 ${r} 不在 route-registry.mjs，頁面已刪除或改名，請移除或更新這一筆`);
  for (const e of registry) {
    const s = subjects[e.route];
    if (s === undefined) continue;
    if (s === NO_SUBJECT) {
      if (!NO_SUBJECT_KINDS.includes(e.kind)) problems.push(`${e.route} 是${e.kind}頁，必須登記主角，不得寫 NO_SUBJECT（只有重導、找不到、其他可以）`);
    } else if (!subjectNames.includes(s)) problems.push(`${e.route} 的主角「${s}」不在 SUBJECTS。先確認沒有現成的主角能沿用，真的是新主角再在 SUBJECTS 加一筆`);
  }
  for (const x of exceptions) if (!registry.some((e) => matches(x, e.route))) problems.push(`例外 ${x.match} 對不到任何頁面。頁面已退場時，請移除這筆例外`);

  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const e of registry) {
    const s = subjects[e.route];
    if (s === undefined || s === NO_SUBJECT || exceptions.some((x) => matches(x, e.route))) continue;
    const key = `${s}\u0000${pageType(e.kind)}`;
    groups.set(key, [...(groups.get(key) ?? []), e.route]);
  }
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const [subject, type] = key.split('\u0000');
    problems.push(`主角「${subject}」的${type}頁已經有 ${list[0]}，又出現 ${list.slice(1).join('、')}。改法：沿用已有的那一頁，不新增第二頁。確實必須不同時，在 page-subjects.mjs 的 SUBJECT_EXCEPTIONS 登記例外：寫 match（路由或前綴）與 basis（ADR-編號或 #票號）`);
  }
  return problems;
}

/**
 * 例外的依據檢查。純函式；查詢由呼叫端提供。
 * @param {SubjectException} exception
 * @param {{ adrExists: (id: string) => boolean, ticketState: (n: number) => 'open' | 'closed' | 'missing' | undefined }} ctx ticketState 回傳 undefined 表示查不了（沒有權限），只檢查格式
 * @returns {string[]}
 */
export function basisProblems(exception, { adrExists, ticketState }) {
  const where = `例外 ${exception.match}`;
  if (!exception.basis.length) return [`${where} 沒有寫決策依據。改法：basis 寫 ADR-編號 或 #票號`];
  const problems = [];
  for (const b of exception.basis) {
    const adr = /^ADR-(\d{4})$/.exec(b);
    const ticket = /^#(\d+)$/.exec(b);
    if (adr) {
      if (!adrExists(adr[1])) problems.push(`${where} 的依據 ${b} 在 docs/adr 查不到`);
    } else if (ticket) {
      if (ticketState(Number(ticket[1])) === 'missing') problems.push(`${where} 的依據 ${b} 查不到這張票`);
    } else problems.push(`${where} 的依據「${b}」格式不對，必須是 ADR-0100 或 #1426 這種寫法`);
  }
  if (exception.retiresWith !== undefined && ticketState(exception.retiresWith) === 'closed') problems.push(`${where} 跟著 #${exception.retiresWith} 退場，那張票已關閉。改法：移除這筆例外，並確認第二頁已刪除`);
  return problems;
}
