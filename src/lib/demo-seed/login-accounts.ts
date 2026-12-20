import { demoDataEnabled } from './enabled';
import { ACCOUNTS, ORGANIZATIONS, type AccountRec, type Capability, type OperatorRole, type OrgRole, type PractitionerKind } from './mock-data/organizations';

// 示範帳號清單（#1088）。登入頁、無組織畫面與操作手冊的帳號表都從 ACCOUNTS 與 ORGANIZATIONS 產生，帳號只定義在示範資料這一處。
// 能登入的帳號才列；代辦帳號沒有人能登入，不列。

export interface DemoLoginAccount {
  email: string;
  /** 一句話的身分：組織名稱、組織種類與角色，或平台營運者的部門與角色。 */
  identity: string;
}

const ORG_ROLE: Record<OrgRole, string> = { admin: '管理員', staff: '業務人員', readonly: '唯讀成員' };
const CAPABILITY: Record<Capability, string> = { rental_management: '代管業者', master_lease_business: '包租業者', brokerage: '經紀業者' };
const PRACTITIONER: Record<PractitionerKind, string> = { rental_manager: '租賃住宅管理人員', broker: '不動產經紀人', sales_agent: '不動產營業員' };
const OPERATOR_ROLE: Record<OperatorRole, string> = { reviewer: '審核員', review_lead: '審核主管', support: '客服', sysadmin: '系統管理員' };

function identityOf(account: AccountRec): string {
  if (account.operator) return `平台營運者（${account.operator.dept}，${OPERATOR_ROLE[account.operator.role]}）`;
  const parts = account.memberships.map((m) => {
    const org = ORGANIZATIONS.find((o) => o.code === m.org);
    const kind = !org ? '' : org.side === 'owner' ? '屋主' : (org.capabilities as readonly Capability[]).map((c) => CAPABILITY[c]).join('、');
    return `${org?.name ?? m.org}（${kind}，${ORG_ROLE[m.role]}）`;
  });
  const credential = account.practitioner ? `，${PRACTITIONER[account.practitioner.kind]}` : '';
  return `${parts.join('、')}${credential}`;
}

export function demoLoginAccounts(): DemoLoginAccount[] {
  return ACCOUNTS.filter((a) => a.canLogin).map((a) => ({ email: a.email, identity: identityOf(a) }));
}

/** 示範站與測試環境回傳清單，其他環境回傳 null（頁面不傳清單給畫面，正式環境的瀏覽器收不到帳號）。 */
export function demoLoginAccountsFor(env: { NODE_ENV?: string; K_SERVICE?: string; E2E_DEMO_DATA?: string } = process.env): DemoLoginAccount[] | null {
  return demoDataEnabled(env) ? demoLoginAccounts() : null;
}

export const MANUAL_ACCOUNTS_BEGIN = '<!-- demo-accounts:begin（由 npm run manual:accounts 從示範資料產生，不手改） -->';
export const MANUAL_ACCOUNTS_END = '<!-- demo-accounts:end -->';

/** 操作手冊「示範帳號與角色」頁的帳號表。手冊與示範資料不一致時，manual-accounts.test.ts 失敗。 */
export function manualAccountsTable(): string {
  const lines = ['| email | 身分 |', '|---|---|'];
  for (const a of demoLoginAccounts()) lines.push(`| \`${a.email}\` | ${a.identity} |`);
  return lines.join('\n');
}

/** 把手冊頁的標記區塊換成最新的帳號表。找不到標記時拋出例外。 */
export function withManualAccountsTable(doc: string): string {
  const begin = doc.indexOf(MANUAL_ACCOUNTS_BEGIN);
  const end = doc.indexOf(MANUAL_ACCOUNTS_END);
  if (begin < 0 || end < begin) throw new Error('手冊頁找不到示範帳號表的標記');
  return `${doc.slice(0, begin)}${MANUAL_ACCOUNTS_BEGIN}\n${manualAccountsTable()}\n${doc.slice(end)}`;
}
