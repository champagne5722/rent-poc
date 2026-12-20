// 後台殼層的導覽定義（規格 §4）：一級頁面＝工作台／物件／合約，層級少於三層，不用 breadcrumb。
// 純資料＋純函式放這裡，讓高亮規則可以直接測（見 nav.test.ts）；icon 留在 AppShell.tsx。
//
// 選單項目登記在 `./nav/<模組>.ts`，每個模組一個檔。這個檔只負責組合與放判斷函式，不放項目內容。
// 項目的名稱在 `./nav/labels.ts`（單一來源）。後台側邊選單分四段（每天先看、資產、業務、設定），
// 每段有哪些項目與順序由下面的 TOP_KEYS、ASSET_KEYS、BUSINESS_KEYS、SETTINGS_KEYS 決定（#249、#877），不由 NAV_MODULES 的順序決定。
// 新模組登記選單項目的步驟（MIL-164）：
//   1. 新增 `./nav/<模組>.ts`，匯出 `export const <模組>Nav = { admin: [...] } as const satisfies NavRegistration`。
//      `admin` 是後台側邊選單，`owner` 是屋主端上方列，`identity` 與 `personal` 是依身分才出現的入口，`hidden` 是沒有選單入口的頁面，欄位都可省略。
//      新項目要放進側邊選單的哪一段，在下面的 TOP_KEYS、ASSET_KEYS、BUSINESS_KEYS、SETTINGS_KEYS 補上 key。
//   2. 在下面加一行 import，再在 NAV_MODULES 加一行。
//   3. NavKey 等型別由 NAV_MODULES 推出來，不用手寫。AppShell.tsx 的 NAV_ICONS 要補新 key 的 icon，tsc 會提醒。
// NAV_MODULES 的排列順序決定屋主端上方列的順序（collect('owner')），所以依畫面順序插入，不依字母順序。
// 兩個模組同時插在相鄰的兩行時，git 會要求手動解衝突；插在不相鄰的位置則自動合併。

import { casesNav } from './nav/cases';
import { contractsNav } from './nav/contracts';
import { designNav } from './nav/design';
import { designSystemNav } from './nav/design-system';
import { NAV_GROUP_LABEL } from './nav/labels';
import { MEMBERS_NAV_HREF, membersNav } from './nav/members';
import { notificationsNav } from './nav/notifications';
import { ownerOverviewNav } from './nav/owner-overview';
import { paymentAccountsNav } from './nav/payment-accounts';
import { inquiriesNav } from './nav/inquiries';
import { DESK_HREF, PRACTICE_HREF, practiceNav } from './nav/practice';
import { PRACTITIONER_HREF, practitionerNav } from './nav/practitioner';
import { propertiesNav } from './nav/properties';
import { requestsNav } from './nav/requests';
import { OWNER_ROOT_HREF, type IdentityKind, type NavEntry, type NavRegistration } from './nav/shared';
import { workbenchNav } from './nav/workbench';

export { DESK_HREF, OWNER_ROOT_HREF, PRACTICE_HREF, PRACTITIONER_HREF };

const NAV_MODULES = [
  workbenchNav,
  // 屋主端上方列的第一項是資產總覽，所以放在最前面（MIL-268）。它沒有後台側邊選單的項目，不影響後台順序
  ownerOverviewNav,
  propertiesNav,
  inquiriesNav,
  casesNav,
  contractsNav,
  requestsNav,
  paymentAccountsNav,
  notificationsNav,
  designNav,
  designSystemNav,
  membersNav,
  practiceNav,
  practitionerNav,
] as const;

type NavModule = (typeof NAV_MODULES)[number];
type ItemsOf<M, K extends keyof NavRegistration> = M extends { readonly [P in K]: readonly (infer I)[] } ? I : never;

/** 依 NAV_MODULES 的順序，收集每個模組在某個位置登記的項目。 */
function collect<K extends keyof NavRegistration>(position: K): readonly NonNullable<NavRegistration[K]>[number][] {
  return NAV_MODULES.flatMap((m) => (m as NavRegistration)[position] ?? []);
}

export type NavKey = ItemsOf<NavModule, 'admin'>['key'];

export type NavItem = {
  key: NavKey;
  label: string;
  href: string;
};

export const NAV_ITEMS: readonly NavItem[] = collect('admin') as readonly NavItem[];

// 成員（MIL-106、#249）：後台的入口在側邊選單底部（./nav/members.ts）。屋主端沒有側邊選單，入口是上方列的「成員」按鈕（AccountBar）。頁面用後台殼層。
export const MEMBERS_HREF = MEMBERS_NAV_HREF;

// 執業主體與審核台（MIL-109）：依目前身分才出現的入口，不放進 NAV_ITEMS（它是所有身分共用的項目）。
// 項目登記在 ./nav/practice.ts。

export type IdentityNavKey = ItemsOf<NavModule, 'identity'>['key'];

export type IdentityNavItem = {
  key: IdentityNavKey;
  label: string;
  href: string;
  /** 目前身分是這個種類（或多種之一）時才顯示。 */
  identity: IdentityKind | readonly IdentityKind[];
};

export const IDENTITY_NAV_ITEMS: readonly IdentityNavItem[] = collect('identity') as readonly IdentityNavItem[];

/** 目前身分該多看到哪些入口。身分還沒載入（null）或沒有專屬入口時是空陣列。 */
export function identityNavItems(identityKind: string | null): readonly IdentityNavItem[] {
  return IDENTITY_NAV_ITEMS.filter((item) =>
    typeof item.identity === 'string' ? item.identity === identityKind : (item.identity as readonly string[]).includes(identityKind ?? ''),
  );
}

/** 執業主體與審核台頁面的選單高亮。 */
export function resolveIdentityNavKey(pathname: string): IdentityNavKey | null {
  return IDENTITY_NAV_ITEMS.find((item) => matches(pathname, item.href))?.key ?? null;
}

// 我的證書（MIL-111）：執業主體組織的成員登錄自己的證書與任職。項目登記在 ./nav/practitioner.ts。

export type PersonalNavKey = ItemsOf<NavModule, 'personal'>['key'];

export type PersonalNavItem = {
  key: PersonalNavKey;
  label: string;
  href: string;
  identity: 'practice';
};

export const PERSONAL_NAV_ITEMS: readonly PersonalNavItem[] = collect('personal') as readonly PersonalNavItem[];

/** 目前身分該多看到哪些個人入口。身分還沒載入（null）或沒有時是空陣列。 */
export function personalNavItems(identityKind: string | null): readonly PersonalNavItem[] {
  return PERSONAL_NAV_ITEMS.filter((item) => item.identity === identityKind);
}

/** 個人入口頁面的選單高亮。 */
export function resolvePersonalNavKey(pathname: string): PersonalNavKey | null {
  return PERSONAL_NAV_ITEMS.find((item) => matches(pathname, item.href))?.key ?? null;
}

// 常駐建約 CTA 的目的地＝物件列表（MIL-209，ADR-0029 決議 1）。案件從物件往下建立，建約精靈不再選物件，
// 入口在租賃單位列與物件詳情，帶 `?property=&kind=` 進 /contracts/new。名稱沿用，以免動到其他畫面的匯入。
export const CREATE_CONTRACT_HREF = '/properties';

/** 登錄申請的頁面都在這個路徑底下（MIL-221）。沒有自己的選單項目，歸在「物件」。 */
const REGISTRATIONS_ROOT_HREF = '/registrations';

/** 合約的頁面都在這個路徑底下。沒有自己的選單項目，歸在「案件」（ADR-0113 決議 8）。 */
const CONTRACTS_ROOT_HREF = '/contracts';

function matches(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

// 殼層分派（MIL-94）：屋主端在 /owner 底下，其他路徑維持後台殼層。既有頁面不搬目錄。
export type ShellKind = 'admin' | 'owner' | 'tenant' | 'front';

// 承租人端（MIL-121）：與屋主端對稱，頁面都在 /tenant 底下，殼層由 src/app/tenant/layout.tsx 提供
export const TENANT_ROOT_HREF = '/tenant';

// 租屋前台（#763）：頁面都在 /rent 底下，有自己的 layout，不套後台殼層
export const FRONT_ROOT_HREF = '/rent';

export function shellFor(pathname: string): ShellKind {
  if (matches(pathname, FRONT_ROOT_HREF)) return 'front';
  // 資產總覽（/owner 本身）放在後台外框裡，和側欄的其他項目同一個外框（設計系統 v2 的總覽範本）。
  // /owner 底下的其他頁面（屋主端的唯讀案件頁）還在屋主端殼層，之後逐頁移過來
  if (pathname === OWNER_ROOT_HREF || pathname === `${OWNER_ROOT_HREF}/`) return 'admin';
  if (matches(pathname, OWNER_ROOT_HREF)) return 'owner';
  if (matches(pathname, TENANT_ROOT_HREF)) return 'tenant';
  return 'admin';
}

// 屋主端選單項目登記在各模組檔的 `owner` 欄位（MIL-268）：資產總覽在 ./nav/owner-overview.ts，物件、案件、申請、通知在各自的檔。
export type OwnerNavKey = ItemsOf<NavModule, 'owner'>['key'];

export type OwnerNavItem = {
  key: OwnerNavKey;
  label: string;
  href: string;
};

export const OWNER_NAV_ITEMS: readonly OwnerNavItem[] = collect('owner') as readonly OwnerNavItem[];

/** 屋主端的唯讀案件頁在 /owner/cases/[id]，高亮「案件」（MIL-268）。 */
const OWNER_CASES_HREF = `${OWNER_ROOT_HREF}/cases`;

/** 屋主端上方列的高亮；/owner 本身是資產總覽，其他子路徑比照後台的前綴規則。 */
export function resolveOwnerNavKey(pathname: string): OwnerNavKey | null {
  if (pathname === OWNER_ROOT_HREF || pathname === `${OWNER_ROOT_HREF}/`) return 'overview';
  if (matches(pathname, OWNER_CASES_HREF)) return 'cases';
  const hit = OWNER_NAV_ITEMS.find(
    (item) => item.href !== OWNER_ROOT_HREF && matches(pathname, item.href),
  );
  return hit?.key ?? null;
}

/** 沒有選單入口、但有頁面的項目（設計）。 */
const HIDDEN_NAV_ITEMS: readonly NavEntry[] = collect('hidden');

/** 這個路徑屬於哪個選單項目，回傳該項目的名稱。不屬於任何項目時是空字串。 */
export function resolveNavLabel(pathname: string): string {
  const identityKey = resolveIdentityNavKey(pathname);
  if (identityKey) return IDENTITY_NAV_ITEMS.find((item) => item.key === identityKey)?.label ?? '';
  const personalKey = resolvePersonalNavKey(pathname);
  if (personalKey) return PERSONAL_NAV_ITEMS.find((item) => item.key === personalKey)?.label ?? '';
  const key = resolveNavKey(pathname);
  if (key) return NAV_ITEMS.find((item) => item.key === key)?.label ?? '';
  return HIDDEN_NAV_ITEMS.find((item) => matches(pathname, item.href))?.label ?? '';
}

/** 選單項目本身的頁面（一級頁面）：路徑等於項目的 href，尾端斜線不算。 */
function isFirstLevel(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const hrefs = [
    ...NAV_ITEMS,
    ...IDENTITY_NAV_ITEMS,
    ...PERSONAL_NAV_ITEMS,
    ...HIDDEN_NAV_ITEMS,
  ].map((item) => item.href);
  return hrefs.includes(path);
}

/**
 * 後台頂部列左側的區域名稱。一級頁面不顯示（選單高亮與頁面標題已說明位置），
 * 二級以下的頁面（詳情、新增、編輯）顯示上層的選單名稱（#249）。
 */
export function resolveRegionName(pathname: string): string {
  return isFirstLevel(pathname) ? '' : resolveNavLabel(pathname);
}

// 後台側邊選單的四段（#877，使用者 2026-12-18 看過線框圖後定案）：每天先看、資產、業務、設定。key 的順序就是畫面順序。
// 頂部沒有標題，其他的標題在 NAV_GROUP_LABEL。線框圖的「收件」等 #842 的頁面、「動產」等 #873 的頁面，做好之前不放沒有頁面的入口：
// 申請與通知先留在頂部，之後併進收件。
// 平台營運者的審核台（desk）放在頂部，營運者的選單不分群。營運者另有「設定」裡的設計系統（design-system）。
const TOP_KEYS: readonly AdminMenuKey[] = ['workbench', 'requests', 'notifications', 'desk'];
const ASSET_KEYS: readonly AdminMenuKey[] = ['owner-overview', 'properties'];
const BUSINESS_KEYS: readonly AdminMenuKey[] = ['cases', 'inquiries'];
const SETTINGS_KEYS: readonly AdminMenuKey[] = ['practice', 'practitioner', 'members', 'payment-accounts', 'design-system'];

export type AdminMenuKey = NavKey | IdentityNavKey | PersonalNavKey;
export type AdminMenuEntry = { key: AdminMenuKey; label: string; href: string };

export interface AdminMenu {
  /** 頂部：沒有標題。 */
  top: readonly AdminMenuEntry[];
  /** 中間的群組。沒有項目時是空陣列（平台營運者）。 */
  groups: readonly { title: string; items: readonly AdminMenuEntry[] }[];
  /** 設定：貼在選單底部，點開才看到項目。 */
  bottom: readonly AdminMenuEntry[];
}

/**
 * 目前身分在後台側邊選單看到的項目、分段與順序。
 * 平台營運者只看到審核台與設定裡的設計系統。身分還沒載入（null）時只有所有身分共用的項目。
 * 選單只是入口：頁面自己的守門邏輯不變。
 */
export function adminMenuFor(identityKind: string | null): AdminMenu {
  const operator = identityKind === 'operator';
  const available = new Map<AdminMenuKey, AdminMenuEntry>();
  for (const item of [...(operator ? [] : NAV_ITEMS), ...identityNavItems(identityKind), ...personalNavItems(identityKind)]) {
    available.set(item.key, { key: item.key, label: item.label, href: item.href });
  }
  const pick = (keys: readonly AdminMenuKey[]) => keys.flatMap((key) => available.get(key) ?? []);
  return {
    top: pick(TOP_KEYS),
    groups: [
      { title: NAV_GROUP_LABEL.assets, items: pick(ASSET_KEYS) },
      { title: NAV_GROUP_LABEL.business, items: pick(BUSINESS_KEYS) },
    ].filter((group) => group.items.length > 0),
    bottom: pick(SETTINGS_KEYS),
  };
}

/** 依目前路徑決定側邊選單要高亮哪一項；不屬於任何一級頁面時回傳 null。 */
export function resolveNavKey(pathname: string): NavKey | null {
  if (pathname === '/') return 'workbench';
  // 登錄申請詳情（MIL-221）是物件頁的一部分，側邊選單高亮「物件」
  if (matches(pathname, REGISTRATIONS_ROOT_HREF)) return 'properties';
  // 合約是案件底下的文件（ADR-0113 決議 8），側邊選單高亮「案件」
  if (matches(pathname, CONTRACTS_ROOT_HREF)) return 'cases';
  const hit = NAV_ITEMS.find((item) => item.href !== '/' && matches(pathname, item.href));
  return hit?.key ?? null;
}
