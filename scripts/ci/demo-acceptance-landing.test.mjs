// 部署後驗收的「登入後的落點」（#1547）：判定、等轉址停下來、簡單落點頁的內容，以及驗收程式的接線。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ACCOUNT_KINDS, ACCOUNT_LABELS, HOME_UI, expectedLanding, homeContentFlow, landingCheckName, landingOutcome, landingProblem, loadLandingPaths, parseLandingPaths, settledPath } from './demo-acceptance-landing.mjs';
import { renderSummary, runCheck } from './demo-acceptance-core.mjs';

const at = (path) => ({ path, settled: true });
const PATHS = { caseList: '/cases', simpleHome: '/home' };
const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('parseLandingPaths：從規則原始檔取出兩個常數', () => {
  assert.deepEqual(parseLandingPaths("export const CASE_LIST_PATH = '/cases';\nexport const SIMPLE_HOME_PATH = '/home';"), PATHS);
});

test('parseLandingPaths 反例：常數改名或消失時丟錯，不用空值', () => {
  assert.throws(() => parseLandingPaths("export const SIMPLE_HOME_PATH = '/home';"), /CASE_LIST_PATH/);
  assert.throws(() => parseLandingPaths("export const CASE_LIST_PATH = '/cases';"), /SIMPLE_HOME_PATH/);
});

test('loadLandingPaths：讀到的值與規則原始檔一致', () => {
  const paths = loadLandingPaths();
  assert.match(read('src/lib/orgs/onboarding-rules.ts'), new RegExp(`CASE_LIST_PATH = '${paths.caseList}'`));
  assert.match(read('src/lib/orgs/onboarding-rules.ts'), new RegExp(`SIMPLE_HOME_PATH = '${paths.simpleHome}'`));
});

test('expectedLanding：業者與屋主組織到案件列表，平台營運者到簡單落點頁，其他身分丟錯', () => {
  assert.equal(expectedLanding('practice', PATHS), '/cases');
  assert.equal(expectedLanding('owner', PATHS), '/cases');
  assert.equal(expectedLanding('operator', PATHS), '/home');
  assert.throws(() => expectedLanding('party', PATHS), /party/);
});

test('每個驗收帳號各有身分種類與結果表的名稱，而且帳號清單與驗收主程式的 ACCOUNTS 一致', () => {
  const main = read('scripts/ci/demo-acceptance.mjs');
  const keys = [...main.slice(main.indexOf('const ACCOUNTS = {')).split('};')[0].matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(Object.keys(ACCOUNT_KINDS).sort(), [...keys].sort());
  assert.deepEqual(Object.keys(ACCOUNT_LABELS).sort(), [...keys].sort());
  assert.equal(keys.length, 7);
});

test('landingCheckName：每個帳號一列「登入後的落點」，名稱不重複', () => {
  const names = Object.keys(ACCOUNT_LABELS).map(landingCheckName);
  assert.equal(new Set(names).size, 7);
  for (const name of names) assert.match(name, / 登入後的落點$/);
});

test('landingProblem：符合回空字串；不符的訊息寫出預期與實際的頁', () => {
  assert.equal(landingProblem('/cases', at('/cases')), '');
  assert.equal(landingProblem('/cases', at('/home')), '落點不符：預期 /cases，實際 /home');
});

test('landingProblem：這次沒有登入成功時，不寫成落點不符', () => {
  assert.equal(landingProblem('/home', undefined), '這次沒有登入成功，沒有驗到落點（預期 /home）');
});

test('landingProblem：路徑一直沒停下來時判失敗，最後剛好讀到預期的頁也一樣', () => {
  assert.equal(landingProblem('/cases', { path: '/cases', settled: false }), '登入後頁面一直在轉址：預期 /cases，最後讀到 /cases');
});

test('landingOutcome：符合時說明寫出實際到的頁', () => {
  assert.deepEqual(landingOutcome('admin', at('/cases'), PATHS), { detail: '停留在 /cases' });
  assert.deepEqual(landingOutcome('operator', at('/home'), PATHS), { detail: '停留在 /home' });
});

test('landingOutcome 反例：業者落在簡單落點頁、營運者落在案件列表、沒登入成功，都丟出預期與實際', () => {
  assert.throws(() => landingOutcome('haoju', at('/home'), PATHS), /預期 \/cases，實際 \/home/);
  assert.throws(() => landingOutcome('operator', at('/cases'), PATHS), /預期 \/home，實際 \/cases/);
  assert.throws(() => landingOutcome('mandateOwner', undefined, PATHS), /預期 \/cases/);
});

test('落點項目經 runCheck：不符判失敗、訊息帶預期與實際；其他項目照常執行', async () => {
  const results = [];
  await runCheck(results, landingCheckName('lin'), () => landingOutcome('lin', at('/home'), PATHS));
  await runCheck(results, '後面的項目', () => undefined);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].detail, '落點不符：預期 /cases，實際 /home');
  assert.equal(results[1].ok, true);
  assert.match(renderSummary(results, 'https://x.example'), /\| lin 登入後的落點 \| 失敗 \| .* \| 落點不符：預期 \/cases，實際 \/home \|/);
});

test('settledPath：轉址途中的路徑不算，連續兩次相同才回傳', async () => {
  const seq = ['/auth/done', '/', '/cases', '/cases'];
  let i = 0;
  const slept = [];
  assert.deepEqual(await settledPath(async () => seq[Math.min(i++, seq.length - 1)], async (ms) => slept.push(ms), { interval: 10 }), at('/cases'));
  assert.equal(i, 4);
  assert.deepEqual(slept, [10, 10, 10]);
});

test('settledPath：一直不停下來時，最多讀 tries 次，回最後讀到的路徑並標成沒停下', async () => {
  let n = 0;
  assert.deepEqual(await settledPath(async () => `/p${n++}`, async () => {}, { tries: 4 }), { path: '/p3', settled: false });
  assert.equal(n, 4);
});

function fakeHome({ identity = '示範業者', hasLogout = true } = {}) {
  const waits = [];
  return {
    waits,
    getByText: (text) => ({
      waitFor: async () => waits.push(text),
      locator: () => ({ textContent: async () => identity }),
    }),
    getByRole: (role, { name }) => ({
      waitFor: async () => {
        if (!hasLogout) throw new Error(`找不到 ${role} ${name}`);
        waits.push(`${role}:${name}`);
      },
    }),
  };
}

test('homeContentFlow：有目前身分與登出時通過', async () => {
  const page = fakeHome();
  await homeContentFlow(page);
  assert.deepEqual(page.waits, [HOME_UI.identityHeading, 'button:登出']);
});

test('homeContentFlow 反例：沒有身分、或沒有登出按鈕時失敗', async () => {
  await assert.rejects(() => homeContentFlow(fakeHome({ identity: '' })), /沒有顯示目前的登入身分/);
  await assert.rejects(() => homeContentFlow(fakeHome({ identity: HOME_UI.noIdentity })), /沒有顯示目前的登入身分/);
  await assert.rejects(() => homeContentFlow(fakeHome({ hasLogout: false })), /找不到/);
});

test('畫面用字對得上 SimpleHome 與 LogoutAction 的原始檔', () => {
  const home = read('src/components/auth/SimpleHome.tsx');
  assert.ok(home.includes(`>${HOME_UI.identityHeading}</p>`));
  assert.ok(home.includes(`'${HOME_UI.noIdentity}'`));
  assert.ok(read('src/components/auth/LogoutAction.tsx').includes(`label = '${HOME_UI.logout}'`));
});

test('驗收主程式：每個帳號一列落點、落點失敗不擋其他項目、只記路徑', () => {
  const main = read('scripts/ci/demo-acceptance.mjs');
  // 前三個帳號在登入的迴圈裡一起接 landingCheck(key, ...)，其餘各自一行
  assert.ok(main.includes("[['admin', 'a.admin'], ['haoju', 'haoju.admin'], ['lin', 'lin']]") && main.includes('await landingCheck(key, [`${label} 登入`]);'));
  for (const key of ['acceptance', 'operator', 'mandateHost', 'mandateOwner']) assert.ok(main.includes(`landingCheck('${key}'`), `${key} 沒有落點項目`);
  // 只取 pathname：查詢字串可能帶憑證，不得進摘要
  assert.ok(main.includes('settledPath(async () => new URL(page.url()).pathname, sleep)'), '登入後要等轉址停下來再記，而且只記路徑');
  assert.ok(main.includes('loadLandingPaths()'), '預期的落點從規則層讀');
  // 其他項目的前置條件不得是落點項目：主程式只靠 landingCheckName 組名稱，沒有別處寫這個名稱
  assert.doesNotMatch(main, /登入後的落點/);
});
