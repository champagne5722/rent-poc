// 路由的版型登記表（#1130、#1128 第三節）：每個 src/app 底下的後台路由一筆，宣告它用哪一種版型。
// 守門測試（route-registry.guard.test.ts，G6）與 page-shell.guard.test.ts 讀這張表；eslint.config.mjs 讀它決定 G5 的範圍。
// 所以它是 .mjs：ESLint 的設定檔不能匯入 .ts。前台 /rent 不在表內（ADR-0107，有自己的 skill 與識別色）。
//
// 欄位：
//   route     網址的樣式。
//   page      src/app 底下的 page.tsx。
//   mains     page.tsx 渲染的主元件（沒有畫面的頁面是空陣列）。
//   template  目標版型：'list'（列表）、'info'（資訊頁）、'single'（單欄）、'shell'（展示站的外框示範頁，不是產品頁的版型）、'prototype'（展示站的原型，假資料）、
//             'official-list'（換成官方外觀的列表，用原型的同一個版型，docs/agents/ui.md 的「正式頁登記使用官方外框」）、
//             'official-detail'（換成官方外觀的詳情，同上，#1394）、'n/a'（不適用）。
//   status    'migrated' 已改用版型，G5、G6 生效；'pending' 待遷移，只檢查舊的共用外框（K1）。
//   kind      頁面種類，盤點用（.scratch/layout-inventory 的分類）。
//   reason    template 是 'n/a' 時必填，寫為什麼不適用。
// 新增 page.tsx 沒有登記時，route-registry.guard.test.ts 失敗。

/** @typedef {'list' | 'info' | 'single' | 'shell' | 'prototype' | 'official-list' | 'official-detail' | 'n/a'} Template */
/** @typedef {{ route: string, page: string, mains: readonly string[], template: Template, status: 'migrated' | 'pending', kind: string, reason?: string }} RouteEntry */

/** 版型對應到主元件裡必須出現的標籤。 */
export const TEMPLATE_TAGS = { list: 'ListTemplate', info: 'InfoTemplate', single: 'SingleTemplate', shell: 'DashboardShellTemplate', prototype: 'PrototypeTemplate', 'official-list': 'DashboardListTemplate', 'official-detail': 'DashboardDetailTemplate' };

const NO_SHELL_PUBLIC = '公開連結頁或登入頁，沒有左側選單（#1128 範圍外）';
const REDIRECT = '只導向其他網址，沒有畫面';
const SIMPLE_HOME = '登入後的簡單落點頁：一張置中的官方卡片，沒有側欄（ADR-0121 決議 3，#1520）';
const DEMO = '示範與內部工具，不是產品畫面（#1128 範圍外）';
const TENANT = '承租人不登入後台（ADR-0100），去留另案（#1128 範圍外）';
const NOT_FOUND = '找不到頁面，沒有版型';

/** @type {RouteEntry[]} */
export const ROUTE_REGISTRY = [
  { route: '/', page: 'src/app/(workbench)/page.tsx', mains: ['src/components/my-todo/MyTodo.tsx'], template: 'list', status: 'pending', kind: '列表' },
  { route: '/cases', page: 'src/app/cases/(list)/page.tsx', mains: ['src/components/case-list/CaseListPage.tsx'], template: 'official-list', status: 'pending', kind: '列表' },
  { route: '/cases/[id]', page: 'src/app/cases/[id]/(detail)/page.tsx', mains: ['src/components/case-detail/CaseDetailNext.tsx'], template: 'official-detail', status: 'pending', kind: '詳情' },
  { route: '/contracts', page: 'src/app/contracts/(list)/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '重導', reason: REDIRECT },
  { route: '/contracts/[id]', page: 'src/app/contracts/[id]/(detail)/page.tsx', mains: ['src/components/contract-doc/ContractDocNext.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/contracts/[id]/attachments/[annex]', page: 'src/app/contracts/[id]/attachments/[annex]/page.tsx', mains: ['src/components/contract-annex/ContractAnnexNext.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/contracts/[id]/edit', page: 'src/app/contracts/[id]/edit/page.tsx', mains: [], template: 'info', status: 'pending', kind: '引導式建立' },
  { route: '/contracts/new', page: 'src/app/contracts/new/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '重導', reason: REDIRECT },
  { route: '/desk', page: 'src/app/desk/(list)/page.tsx', mains: ['src/components/DeskQueue.tsx'], template: 'list', status: 'migrated', kind: '列表' },
  { route: '/desk/co-owner-consents/[id]', page: 'src/app/desk/co-owner-consents/[id]/page.tsx', mains: ['src/components/CoOwnerConsentReviewPanel.tsx'], template: 'info', status: 'migrated', kind: '詳情' },
  { route: '/desk/items/[id]', page: 'src/app/desk/items/[id]/page.tsx', mains: ['src/components/CredentialReviewPanel.tsx', 'src/components/DeskItemPanel.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/desk/ownership/[id]', page: 'src/app/desk/ownership/[id]/page.tsx', mains: ['src/components/OwnershipReviewPanel.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/inquiries', page: 'src/app/inquiries/(list)/page.tsx', mains: ['src/components/InquiryList.tsx'], template: 'list', status: 'pending', kind: '列表' },
  { route: '/inquiries/[id]', page: 'src/app/inquiries/[id]/(detail)/page.tsx', mains: ['src/components/InquiryDetail.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/notifications', page: 'src/app/notifications/(list)/page.tsx', mains: ['src/components/NotificationList.tsx'], template: 'list', status: 'pending', kind: '列表' },
  { route: '/payment-accounts', page: 'src/app/payment-accounts/(list)/page.tsx', mains: ['src/components/PaymentAccountList.tsx'], template: 'list', status: 'pending', kind: '列表' },
  { route: '/practice', page: 'src/app/practice/(page)/page.tsx', mains: ['src/components/PracticePanel.tsx'], template: 'single', status: 'pending', kind: '設定' },
  { route: '/practitioner', page: 'src/app/practitioner/(page)/page.tsx', mains: ['src/components/PractitionerPanel.tsx'], template: 'single', status: 'pending', kind: '設定' },
  { route: '/properties', page: 'src/app/properties/(list)/page.tsx', mains: ['src/components/RegistrationsPage.tsx', 'src/components/asset-list/AssetListNext.tsx'], template: 'list', status: 'pending', kind: '列表' },
  { route: '/properties/[id]', page: 'src/app/properties/[id]/(detail)/page.tsx', mains: ['src/components/asset-detail/AssetDetailNext.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/properties/new', page: 'src/app/properties/new/page.tsx', mains: ['src/components/PropertyNewPage.tsx'], template: 'info', status: 'pending', kind: '引導式建立' },
  { route: '/registrations/[id]', page: 'src/app/registrations/[id]/page.tsx', mains: ['src/components/RegistrationDetail.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/requests', page: 'src/app/requests/(list)/page.tsx', mains: ['src/components/mandate-requests/RequestList.tsx'], template: 'list', status: 'pending', kind: '列表' },
  {
    route: '/requests/[id]',
    page: 'src/app/requests/[id]/(detail)/page.tsx',
    mains: ['src/components/mandate-requests/OwnerRequestDetail.tsx', 'src/components/mandate-requests/PracticeRequestDetail.tsx'],
    template: 'info',
    status: 'pending',
    kind: '詳情',
  },
  { route: '/requests/new', page: 'src/app/requests/new/page.tsx', mains: ['src/components/mandate-requests/RequestNewPage.tsx'], template: 'info', status: 'pending', kind: '引導式建立' },
  { route: '/requests/proxy/[id]', page: 'src/app/requests/proxy/[id]/page.tsx', mains: ['src/components/proxy-requests/ProxyRequestDetail.tsx'], template: 'info', status: 'pending', kind: '詳情' },
  { route: '/requests/proxy/new', page: 'src/app/requests/proxy/new/page.tsx', mains: ['src/components/proxy-requests/ProxyRequestNewPage.tsx'], template: 'info', status: 'pending', kind: '引導式建立' },
  // 設計系統展示站（#1132）：只開給平台營運者。tokens 是品牌色的設定頁，舊後台頁刪完時一起刪（ADR-0121）
  { route: '/settings/design-system', page: 'src/app/settings/design-system/page.tsx', mains: ['src/components/design-system-settings/DesignSystemOverview.tsx'], template: 'official-list', status: 'migrated', kind: '列表' },
  {
    route: '/settings/design-system/tokens',
    page: 'src/app/settings/design-system/tokens/page.tsx',
    mains: ['src/components/design-system-settings/DesignSystemSettings.tsx'],
    template: 'single',
    status: 'migrated',
    kind: '設定',
  },
  // 應用組合：用官方外觀的元件與版型組成的完整示範頁，固定的示範資料
  { route: '/settings/design-system/compositions/shell', page: 'src/app/settings/design-system/compositions/shell/page.tsx', mains: ['src/components/design-system-settings/ShellComposition.tsx'], template: 'shell', status: 'migrated', kind: '總覽' },
  { route: '/settings/design-system/compositions/list', page: 'src/app/settings/design-system/compositions/list/page.tsx', mains: ['src/components/design-system-settings/ListComposition.tsx'], template: 'official-list', status: 'migrated', kind: '列表' },
  // 原型：給使用者確認畫面與操作，假資料，確認後才串接
  { route: '/settings/design-system/prototypes/cases', page: 'src/app/settings/design-system/prototypes/cases/page.tsx', mains: ['src/components/design-system-settings/CasesPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '列表' },
  { route: '/settings/design-system/prototypes/cases/[id]', page: 'src/app/settings/design-system/prototypes/cases/[id]/page.tsx', mains: ['src/components/design-system-settings/CasesPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/case-owner-view', page: 'src/app/settings/design-system/prototypes/case-owner-view/page.tsx', mains: ['src/components/design-system-settings/OwnerViewPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/documents/[id]', page: 'src/app/settings/design-system/prototypes/documents/[id]/page.tsx', mains: ['src/components/design-system-settings/CasesPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/properties/new', page: 'src/app/settings/design-system/prototypes/properties/new/page.tsx', mains: ['src/components/design-system-settings/PropertiesPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '引導式建立' },
  { route: '/settings/design-system/prototypes/second-admin', page: 'src/app/settings/design-system/prototypes/second-admin/page.tsx', mains: ['src/components/design-system-settings/SecondAdminPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '列表' },
  { route: '/settings/design-system/prototypes/signature-editor', page: 'src/app/settings/design-system/prototypes/signature-editor/page.tsx', mains: ['src/components/design-system-settings/SignatureEditorPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/paper-confirm', page: 'src/app/settings/design-system/prototypes/paper-confirm/page.tsx', mains: ['src/components/design-system-settings/PaperConfirmPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '其他' },
  { route: '/settings/design-system/prototypes/asset-home', page: 'src/app/settings/design-system/prototypes/asset-home/page.tsx', mains: ['src/components/design-system-settings/AssetHomePrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/asset-sale', page: 'src/app/settings/design-system/prototypes/asset-sale/page.tsx', mains: ['src/components/design-system-settings/AssetSalePrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/asset-money', page: 'src/app/settings/design-system/prototypes/asset-money/page.tsx', mains: ['src/components/design-system-settings/AssetMoneyPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/asset-entry', page: 'src/app/settings/design-system/prototypes/asset-entry/page.tsx', mains: ['src/components/design-system-settings/AssetEntryPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '引導式建立' },
  { route: '/settings/design-system/prototypes/asset-docs', page: 'src/app/settings/design-system/prototypes/asset-docs/page.tsx', mains: ['src/components/design-system-settings/AssetDocsPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/asset-matters', page: 'src/app/settings/design-system/prototypes/asset-matters/page.tsx', mains: ['src/components/design-system-settings/AssetMattersPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '詳情' },
  { route: '/settings/design-system/prototypes/[...path]', page: 'src/app/settings/design-system/prototypes/[...path]/page.tsx', mains: ['src/components/design-system-settings/PendingPrototype.tsx'], template: 'prototype', status: 'migrated', kind: '其他' },
  { route: '/settings/members', page: 'src/app/settings/members/(list)/page.tsx', mains: ['src/components/MembersPanel.tsx'], template: 'single', status: 'pending', kind: '設定' },
  // 屋主端：用同一個後台外框（#1128 D6），頁面待遷移
  { route: '/owner', page: 'src/app/owner/(overview)/page.tsx', mains: ['src/components/asset-overview/AssetOverviewNext.tsx'], template: 'single', status: 'pending', kind: '總覽' },
  { route: '/owner/[...rest]', page: 'src/app/owner/[...rest]/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '找不到', reason: NOT_FOUND },
  { route: '/owner/cases/[id]', page: 'src/app/owner/cases/[id]/page.tsx', mains: [], template: 'info', status: 'pending', kind: '詳情' },
  // 承租人端
  { route: '/tenant', page: 'src/app/tenant/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '列表', reason: TENANT },
  { route: '/tenant/[...rest]', page: 'src/app/tenant/[...rest]/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '找不到', reason: NOT_FOUND },
  { route: '/tenant/cases/[id]', page: 'src/app/tenant/cases/[id]/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '詳情', reason: TENANT },
  // 登入與公開連結頁
  { route: '/login', page: 'src/app/login/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '其他', reason: NO_SHELL_PUBLIC },
  { route: '/home', page: 'src/app/home/page.tsx', mains: ['src/components/auth/SimpleHome.tsx'], template: 'n/a', status: 'pending', kind: '其他', reason: SIMPLE_HOME },
  { route: '/confirm/[code]', page: 'src/app/confirm/[code]/page.tsx', mains: [], template: 'n/a', status: 'migrated', kind: '其他', reason: NO_SHELL_PUBLIC },
  { route: '/proxy-confirm/[code]', page: 'src/app/proxy-confirm/[code]/page.tsx', mains: [], template: 'n/a', status: 'migrated', kind: '其他', reason: NO_SHELL_PUBLIC },
  { route: '/sublease-consent/[code]', page: 'src/app/sublease-consent/[code]/page.tsx', mains: [], template: 'n/a', status: 'migrated', kind: '其他', reason: NO_SHELL_PUBLIC },
  { route: '/request/[code]', page: 'src/app/request/[code]/page.tsx', mains: [], template: 'n/a', status: 'migrated', kind: '其他', reason: NO_SHELL_PUBLIC },
  // 示範與內部工具
  { route: '/demo/mail', page: 'src/app/demo/mail/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '其他', reason: DEMO },
  { route: '/demo/otp', page: 'src/app/demo/otp/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '其他', reason: DEMO },
  { route: '/demo/sms', page: 'src/app/demo/sms/page.tsx', mains: [], template: 'n/a', status: 'pending', kind: '其他', reason: DEMO },
];

/** 已改用版型的頁面檔與主元件。G5（頁面只組合）的範圍：eslint.config.mjs 讀它。 */
export function migratedSources() {
  return ROUTE_REGISTRY.filter((e) => e.status === 'migrated').flatMap((e) => [e.page, ...e.mains]);
}

/** 前台 /rent 不在登記表（ADR-0107）。 */
export const isFrontSitePage = (/** @type {string} */ page) => page.startsWith('src/app/rent/');

/**
 * 登記表與實際頁面檔的差異。回傳漏登記的與過期的。純函式，測試用假資料驗它抓得到。
 * @param {readonly string[]} pages src/app 底下實際的 page.tsx
 * @param {readonly RouteEntry[]} registry
 */
export function diffRegistry(pages, registry) {
  const actual = pages.filter((p) => !isFrontSitePage(p));
  const listed = registry.map((e) => e.page);
  return { missing: actual.filter((p) => !listed.includes(p)), stale: listed.filter((p) => !actual.includes(p)) };
}

/**
 * 已遷移的項目，主元件的原始碼有沒有用到登記的版型標籤。回傳違規說明。
 * @param {RouteEntry} entry
 * @param {(path: string) => string} readSource 讀去掉註解的原始碼
 */
export function templateProblems(entry, readSource) {
  if (entry.template === 'n/a') return entry.reason ? [] : [`${entry.route}：版型是 n/a 必須寫理由`];
  if (entry.status !== 'migrated') return [];
  const tag = TEMPLATE_TAGS[entry.template];
  if (entry.mains.length === 0) return [`${entry.route}：已遷移的路由必須有主元件`];
  return entry.mains.filter((m) => !new RegExp(`<${tag}[\\s/<>]`).test(readSource(m))).map((m) => `${entry.route}：${m} 沒有用登記的版型 <${tag}>`);
}

/**
 * 待遷移（status 'pending'）頁面數的上限（#1132）。起點是 2026-12-21 的實際數字 40（含 14 個版型 n/a 的頁面）。
 * 只減不增：遷移完一頁就把這個數字降成新的 pending 數，新頁面必須直接用版型（status 'migrated'）。
 */
export const PENDING_LIMIT = 37;

/**
 * 待遷移的頁面數和上限比對。回傳違規說明；多於上限是新增了待遷移的頁面，少於上限是上限沒有跟著降。
 * @param {readonly RouteEntry[]} registry
 * @param {number} limit
 */
export function pendingLimitProblems(registry, limit) {
  const pending = registry.filter((e) => e.status === 'pending').length;
  if (pending > limit) return [`待遷移的頁面有 ${pending} 個，多於上限 ${limit}。新頁面必須直接用版型（status 'migrated'），不得登記成 'pending'`];
  if (pending < limit) return [`待遷移的頁面剩 ${pending} 個，少於上限 ${limit}。把 route-registry.mjs 的 PENDING_LIMIT 改成 ${pending}，讓遷移的成果不會悄悄退回去`];
  return [];
}
