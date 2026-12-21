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
const OPERATOR_ROLE: Record<OperatorRole, string> = { reviewer: '審核人員', review_lead: '審核主管', support: '客服人員', sysadmin: '系統管理員' };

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

export const DEMO_SERVICE_NAME = 'rent-poc-demo';

type DemoEnv = { NODE_ENV?: string; K_SERVICE?: string; E2E_DEMO_DATA?: string };

/**
 * 登入頁列示範帳號的環境判斷（#955、#986）。畫面一律讀資料庫，這是示範資料唯一剩下的出口。
 *   NODE_ENV 不是 production：本機開發、vitest、Playwright 的 next dev。
 *   K_SERVICE 是示範站的服務名稱：Cloud Run 一定會注入它（docs/deployment.md，服務 rent-poc-demo）。
 *   E2E_DEMO_DATA 是 1 而且不在 Cloud Run（沒有 K_SERVICE）：E2E 在正式建置上跑（#940、#1131），NODE_ENV 一定是 production，
 *     由外殼 scripts/e2e/run-e2e.sh 宣告自己是測試環境。部署的環境一定有 K_SERVICE，所以這個變數在正式站設錯也無效。
 * 其他的 production 一律關閉。以後新增正式站時，服務名稱不同，自然關閉。
 */
export function demoAccountsEnabled(env: DemoEnv = process.env): boolean {
  if (env.NODE_ENV !== 'production') return true;
  if (env.K_SERVICE) return env.K_SERVICE === DEMO_SERVICE_NAME;
  return env.E2E_DEMO_DATA === '1';
}

export function demoLoginAccounts(): DemoLoginAccount[] {
  return ACCOUNTS.filter((a) => a.canLogin).map((a) => ({ email: a.email, identity: identityOf(a) }));
}

/** 示範站與測試環境回傳清單，其他環境回傳 null（頁面不傳清單給畫面，正式環境的瀏覽器收不到帳號）。 */
export function demoLoginAccountsFor(env: DemoEnv = process.env): DemoLoginAccount[] | null {
  return demoAccountsEnabled(env) ? demoLoginAccounts() : null;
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
