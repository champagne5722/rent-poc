import { readFileSync } from 'node:fs';

// 部署後驗收的「登入後的落點」（#1547，ADR-0121 決議 4）：每個驗收帳號登入後停留的頁，必須是落點規則指定的頁。
// 預期的頁不在這裡抄一份：執行時從 src/lib/orgs/onboarding-rules.ts 讀 CASE_LIST_PATH 與 SIMPLE_HOME_PATH。
// 這裡只寫「哪種身分用哪一個常數」；它和規則層 landingPathFor 的對照由 src/lib/orgs/demo-acceptance-landing.test.ts 守住。
// 只寫頁的路徑：不印查詢字串、驗證碼或任何憑證。

const RULES = new URL('../../src/lib/orgs/onboarding-rules.ts', import.meta.url);

/** 驗收帳號的身分種類（與 IdentityOption.kind 相同）：業者、屋主組織、平台營運者。 */
export const ACCOUNT_KINDS = {
  admin: 'practice',
  haoju: 'owner',
  lin: 'owner',
  acceptance: 'owner',
  operator: 'operator',
  mandateHost: 'practice',
  mandateOwner: 'owner',
};

/** 結果表的帳號名稱（每個帳號一列「登入後的落點」）。 */
export const ACCOUNT_LABELS = {
  admin: 'a.admin',
  haoju: 'haoju.admin',
  lin: 'lin',
  acceptance: '驗收專用屋主組織管理員',
  operator: '平台營運者',
  mandateHost: '驗收專用代管業者管理員',
  mandateOwner: '驗收專用委託人（屋主）',
};

/** 簡單落點頁的畫面用字，測試（demo-acceptance-landing.test.mjs）對照 SimpleHome.tsx 與 LogoutAction.tsx。 */
export const HOME_UI = { identityHeading: '目前的登入身分', noIdentity: '還沒有選定身分', logout: '登出' };

export const landingCheckName = (key) => `${ACCOUNT_LABELS[key]} 登入後的落點`;

/** 從落點規則的原始檔取出兩個落點常數。找不到就丟錯：規則改了名稱而驗收沒跟著改時，不能默默用空值。 */
export function parseLandingPaths(source) {
  const read = (name) => {
    const found = String(source).match(new RegExp(`export const ${name} = '(/[^']*)'`));
    if (!found) throw new Error(`落點規則（src/lib/orgs/onboarding-rules.ts）找不到 ${name}，驗收必須跟著改`);
    return found[1];
  };
  return { caseList: read('CASE_LIST_PATH'), simpleHome: read('SIMPLE_HOME_PATH') };
}

export function loadLandingPaths() {
  return parseLandingPaths(readFileSync(RULES, 'utf8'));
}

/** 某種身分登入後預期的頁：業者與屋主組織到案件列表，平台營運者到簡單落點頁。 */
export function expectedLanding(kind, paths) {
  if (kind === 'practice' || kind === 'owner') return paths.caseList;
  if (kind === 'operator') return paths.simpleHome;
  throw new Error(`驗收沒有定義「${kind}」身分的落點`);
}

/**
 * 登入離開登入頁的當下可能還在轉址：讀目前的路徑，等到連續兩次相同才當成停留的頁（最多 tries 次）。
 * readPath 回目前頁的路徑（只取 pathname）。讀滿次數仍沒停下時 settled 是 false，由落點項目判失敗，不在登入時丟例外（不影響其他項目）。
 */
export async function settledPath(readPath, sleep, { tries = 10, interval = 500 } = {}) {
  let last = await readPath();
  for (let i = 1; i < tries; i++) {
    await sleep(interval);
    const next = await readPath();
    if (next === last) return { path: next, settled: true };
    last = next;
  }
  return { path: last, settled: false };
}

/** 落點的問題；沒有問題時回空字串。landing 是登入時記下的 { path, settled }，這次沒有登入成功時是 undefined。 */
export function landingProblem(expected, landing) {
  if (!landing) return `這次沒有登入成功，沒有驗到落點（預期 ${expected}）`;
  if (!landing.settled) return `登入後頁面一直在轉址：預期 ${expected}，最後讀到 ${landing.path}`;
  return landing.path === expected ? '' : `落點不符：預期 ${expected}，實際 ${landing.path}`;
}

/** 一個帳號的落點項目。有問題時丟例外，runCheck 判失敗。 */
export function landingOutcome(key, landing, paths) {
  const problem = landingProblem(expectedLanding(ACCOUNT_KINDS[key], paths), landing);
  if (problem) throw new Error(problem);
  return { detail: `停留在 ${landing.path}` };
}

/** 平台營運者的簡單落點頁：頁面上有目前身分與登出。page 只要有 getByText 與 getByRole。 */
export async function homeContentFlow(page, { timeout = 15_000 } = {}) {
  await page.getByText(HOME_UI.identityHeading).waitFor({ timeout });
  const identity = (await page.getByText(HOME_UI.identityHeading).locator('xpath=following-sibling::p[1]').textContent({ timeout }))?.trim() ?? '';
  if (!identity || identity === HOME_UI.noIdentity) throw new Error('簡單落點頁沒有顯示目前的登入身分');
  await page.getByRole('button', { name: HOME_UI.logout }).waitFor({ timeout });
}
