import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { adminMenuFor } from '@/lib/nav';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL } from '@/lib/nav/labels';
import { demoShellView } from './demo-shell';
import { PROTOTYPE_MARK } from './prototype-cases';

// 只有一位管理員的提醒的原型（#1788、ADR-0128、對照表 I38）：成員頁與我的待辦兩個畫面。假資料，不讀資料庫、不寫入資料。
// 來源是主控定，不是使用者的決定，也沒有法條要求。提醒的文字是草稿（原稿的「租約」照詞彙表寫成「合約」）；正式串接在 #1787。

export const SECOND_ADMIN_HREF = `${DESIGN_SYSTEM_HREF}/prototypes/second-admin`;

export const REMINDER = {
  title: '加第二位管理員',
  text: '這個組織只有你一位管理員。你無法登入的時候，沒有其他人能處理這裡的合約與押金紀錄。建議再加一位你信任的人當管理員。',
  action: '邀請管理員',
  invited: '已送出邀請，等對方接受',
} as const;

const SCREENS = [
  { id: 'members', label: NAV_LABEL.members },
  { id: 'todo', label: NAV_LABEL.workbench },
] as const;
export const SECOND_ADMIN_SITUATIONS = [
  { id: 'one', label: '一位管理員' },
  { id: 'two', label: '兩位管理員' },
  { id: 'no-asset', label: '還沒有資產' },
  { id: 'invited', label: '已送出邀請' },
] as const;
export const SECOND_ADMIN_DATA_STATES = [
  { id: 'normal', label: '一般' },
  { id: 'long', label: '資料很長' },
  { id: 'loading', label: '載入中' },
  { id: 'error', label: '載入失敗' },
] as const;

export interface SecondAdminParams {
  screen: (typeof SCREENS)[number]['id'];
  state: (typeof SECOND_ADMIN_SITUATIONS)[number]['id'];
  data: (typeof SECOND_ADMIN_DATA_STATES)[number]['id'];
  /** 從提醒按「邀請管理員」過來：邀請表單的角色先選管理員，游標在 email。 */
  invite: boolean;
}

const pick = <T extends string>(options: readonly { id: T }[], value: unknown): T | undefined => {
  const one = Array.isArray(value) ? value[0] : value;
  return options.find((option) => option.id === one)?.id;
};

/** 網址參數轉成一種組合。不認得的值用預設。 */
export function secondAdminParams(raw: Partial<Record<keyof SecondAdminParams, unknown>>): SecondAdminParams {
  return {
    screen: pick(SCREENS, raw.screen) ?? 'members',
    state: pick(SECOND_ADMIN_SITUATIONS, raw.state) ?? 'one',
    data: pick(SECOND_ADMIN_DATA_STATES, raw.data) ?? 'normal',
    invite: (Array.isArray(raw.invite) ? raw.invite[0] : raw.invite) === '1',
  };
}

/** 一種組合的網址。預設值不寫。 */
export function secondAdminHref(p: SecondAdminParams): string {
  const query = new URLSearchParams();
  if (p.screen !== 'members') query.set('screen', p.screen);
  if (p.state !== 'one') query.set('state', p.state);
  if (p.data !== 'normal') query.set('data', p.data);
  if (p.invite) query.set('invite', '1');
  const text = query.toString();
  return text === '' ? SECOND_ADMIN_HREF : `${SECOND_ADMIN_HREF}?${text}`;
}

/** 提醒的兩種樣子：有邀請動作，或已送出邀請。null 是不出現。 */
export function secondAdminReminder(facts: { admins: number; hasAsset: boolean; adminInvited: boolean }): 'invite' | 'invited' | null {
  if (facts.admins !== 1 || !facts.hasAsset) return null;
  return facts.adminInvited ? 'invited' : 'invite';
}

// ---- 示範資料 ----

export interface DemoMember {
  name: string;
  email: string;
  role: string;
  joinedOn: string;
}
export interface DemoInvitation {
  email: string;
  role: string;
  invitedOn: string;
}
export interface DemoTodo {
  id: string;
  title: string;
  place: string;
}
export interface SecondAdminView {
  screen: SecondAdminParams['screen'];
  status: 'ready' | 'loading' | 'error';
  reminder: ReturnType<typeof secondAdminReminder>;
  members: readonly DemoMember[];
  invitations: readonly DemoInvitation[];
  /** 我的待辦裡提醒以外的列。 */
  todos: readonly DemoTodo[];
  invite: boolean;
  /** 「邀請管理員」連到的地方（成員頁的邀請表單）。 */
  inviteHref: string;
  /** 送出管理員邀請之後的狀況。 */
  invitedHref: string;
  retryHref: string;
}

const OWNER = '王小明';
const ORG = '王小明';
const LONG_NAME = '歐陽王小明（代表新北市板橋區文化路一段物件的全體家屬共同使用的帳號）';
const LONG_EMAIL = 'wang.xiaoming.household.shared.account.for.banqiao.property@example.com';
const PLACE = '信義路三段 120 號 5 樓';
const LONG_PLACE = '桃園市中壢區中央西路二段 30 巷 12 弄 8 號 15 樓之 10（含地下二層平面車位編號 137 與屋頂儲藏室）';

function membersOf(p: SecondAdminParams): DemoMember[] {
  const long = p.data === 'long';
  const first = { name: long ? LONG_NAME : OWNER, email: long ? LONG_EMAIL : 'owner@example.com', role: '管理員', joinedOn: '2026-11-01' };
  const second = p.state === 'two' ? [{ name: '王小華', email: 'family@example.com', role: '管理員', joinedOn: '2026-12-20' }] : [];
  const many = long ? Array.from({ length: 30 }, (_, i) => ({ name: `協助處理的親友 ${i + 1}`, email: `helper${i + 1}@example.com`, role: '唯讀', joinedOn: '2026-12-01' })) : [];
  return [first, ...second, ...many];
}

function todosOf(p: SecondAdminParams): DemoTodo[] {
  // 還沒有任何資產的組織不會有租約與詢問的待辦
  if (p.state === 'no-asset') return [];
  if (p.data === 'long') return Array.from({ length: 30 }, (_, i) => ({ id: `long-${i}`, title: '送簽住宅租賃合約', place: `${LONG_PLACE} ${i + 1}` }));
  return [
    { id: 'sign', title: '送簽住宅租賃合約', place: PLACE },
    { id: 'inquiry', title: '回覆詢問', place: '南京東路五段 250 號 9 樓' },
  ];
}

export function secondAdminView(p: SecondAdminParams): SecondAdminView {
  const status = p.data === 'loading' ? 'loading' : p.data === 'error' ? 'error' : 'ready';
  const members = membersOf(p);
  const invitations = p.state === 'invited' ? [{ email: 'family@example.com', role: '管理員', invitedOn: '2026-12-28' }] : [];
  return {
    screen: p.screen,
    status,
    reminder:
      status === 'ready'
        ? secondAdminReminder({ admins: members.filter((m) => m.role === '管理員').length, hasAsset: p.state !== 'no-asset', adminInvited: invitations.length > 0 })
        : null,
    members,
    invitations,
    todos: todosOf(p),
    invite: p.invite,
    inviteHref: secondAdminHref({ ...p, screen: 'members', invite: true }),
    invitedHref: secondAdminHref({ ...p, state: 'invited', invite: false }),
    retryHref: secondAdminHref({ ...p, data: 'normal' }),
  };
}

/** 個人屋主的外框：選單照屋主身分，「成員」與「我的待辦」連回原型自己。 */
function shellOf(p: SecondAdminParams) {
  const base = demoShellView().data;
  const href: Record<string, string> = {
    members: secondAdminHref({ ...p, screen: 'members', invite: false }),
    workbench: secondAdminHref({ ...p, screen: 'todo', invite: false }),
  };
  const linked = <T extends { key: string; href?: string }>(items: readonly T[]) => items.map((item) => (href[item.key] ? { ...item, href: href[item.key] } : item));
  const menu = adminMenuFor('owner');
  return {
    ...base,
    org: ORG,
    selected: p.screen === 'members' ? 'members' : 'workbench',
    user: { name: OWNER, org: ORG },
    menu: { top: linked(menu.top), groups: menu.groups.map((group) => ({ ...group, items: linked(group.items) })), bottom: linked(menu.bottom) },
  };
}

/** 版型要的資料；畫面內容由主元件傳進版型（secondAdminView）。 */
export function secondAdminPrototype(p: SecondAdminParams): PrototypeTemplateProps {
  const to = (change: Partial<SecondAdminParams>) => secondAdminHref({ ...p, invite: false, ...change });
  return {
    title: p.screen === 'members' ? NAV_LABEL.members : NAV_LABEL.workbench,
    mark: PROTOTYPE_MARK,
    shell: shellOf(p),
    situations: [
      { label: '切換要看的畫面', current: p.screen, showLabel: true, options: SCREENS.map((s) => ({ ...s, href: to({ screen: s.id }) })) },
      { label: '切換組織的狀況', current: p.state, showLabel: true, options: SECOND_ADMIN_SITUATIONS.map((s) => ({ ...s, href: to({ state: s.id }) })) },
      { label: '切換資料的狀況', current: p.data, showLabel: true, options: SECOND_ADMIN_DATA_STATES.map((s) => ({ ...s, href: to({ data: s.id }) })) },
    ],
  };
}
