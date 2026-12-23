// 找租屋地圖截圖（#1324）的 workflow 與接線的靜態檢查。不解析 YAML，只做文字比對，同 workflows-walkthrough.test.mjs。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

test('map-shots workflow：手動與限定路徑的 PR 兩種啟動方式，不排程、不推送觸發', async () => {
  const text = code(await read('.github/workflows/map-shots.yml'));
  assert.match(text, /^\s{2}workflow_dispatch:/m);
  assert.match(text, /^\s{2}pull_request:\n\s{4}paths:/m);
  assert.doesNotMatch(text, /^\s{2}(push|schedule|workflow_call):/m);
  for (const path of ['e2e/map-shots/**', 'scripts/ci/map-shots-*.mjs', 'scripts/e2e/**', 'scripts/smoke/pg-socket-server.mjs', 'playwright.config.ts', '.github/workflows/map-shots.yml', 'src/components/front/map/**', 'src/lib/map/**']) {
    assert.ok(text.includes(`'${path}'`), path);
  }
});

test('map-shots workflow：權限只有 contents: read，不需要密碼、金鑰或雲端登入，不連示範站', async () => {
  const text = code(await read('.github/workflows/map-shots.yml'));
  assert.match(text, /permissions:\n\s{2}contents: read/);
  assert.doesNotMatch(text, /id-token|google-github-actions|\$\{\{\s*secrets\./);
  assert.doesNotMatch(text, /DEMO_VERIFY|WALK_TARGET|demo-acceptance|run\.app|\.a\.run/);
  assert.equal([...text.matchAll(/^\s{2}\w[\w-]*:\s*(read|write)$/gm)].filter((m) => m[1] === 'write').length, 0);
});

test('map-shots workflow：用既有的起站外殼跑 map-shots 專案，只上傳截圖，保存期限不超過 3 天', async () => {
  const text = code(await read('.github/workflows/map-shots.yml'));
  assert.match(text, /scripts\/e2e\/run-e2e\.sh map-shots/);
  const upload = text.slice(text.indexOf('upload-artifact'));
  assert.match(upload, /map-shots-out/);
  assert.doesNotMatch(upload, /e2e-results|\.log|trace/);
  const days = Number(upload.match(/retention-days:\s*(\d+)/)?.[1]);
  assert.ok(days >= 1 && days <= 3, `保存期限 ${days} 天`);
  assert.match(upload, /if-no-files-found: error/, '沒有截圖時上傳步驟必須失敗');
});

test('map-shots workflow 的逾時：最壞情況先由種子等待逾時，不是整個工作被中斷', async () => {
  const minutes = Number((await read('.github/workflows/map-shots.yml')).match(/timeout-minutes:\s*(\d+)/)[1]);
  const shell = await read('scripts/e2e/run-e2e.sh');
  const seedWait = Number(shell.match(/PG_WAIT=1200/) ? 1200 : NaN);
  assert.ok(Number.isFinite(seedWait), '找不到種子等待上限 PG_WAIT=1200');
  const seconds = (spec) => [...spec.matchAll(/test\.setTimeout\((\d+(?:_\d+)*)\)/g)].map((m) => Number(m[1].replaceAll('_', '')) / 1000);
  // 地圖的測試跑 2 次（VARIANTS）；照片檔的前台測試跑 2 次（for 迴圈：電腦版與手機版），後台測試跑 1 次
  const [map] = seconds(await read('e2e/map-shots/search-map.shot.ts'));
  const [front, admin] = seconds(await read('e2e/map-shots/listing-photos.shot.ts'));
  assert.ok(map > 0 && front > 0 && admin > 0, '找不到 test.setTimeout');
  // 安裝與建置 15 分鐘 + 種子等待 + 所有截圖測試的逾時
  const worst = 15 + seedWait / 60 + (2 * map + 2 * front + admin) / 60;
  assert.ok(worst < minutes, `最壞情況 ${worst} 分鐘，workflow 只有 ${minutes} 分鐘`);
  assert.ok(seedWait / 60 + 15 < minutes, '種子等待逾時必須早於 workflow 逾時');
});

test('外殼等資料庫只認整行 ready，pg-socket-server 印的就是整行 ready', async () => {
  const shell = await read('scripts/e2e/run-e2e.sh');
  assert.match(shell, /wait_for "\$PG_LOG" ready "\$PG_WAIT" "\$PG_PID" -x/);
  assert.match(shell, /grep -q \$\{5:-\} -- "\$2"/);
  assert.match(await read('scripts/smoke/pg-socket-server.mjs'), /console\.log\('ready'\);/);
  assert.match(await read('.gitignore'), /^\/map-shots-out\/$/m);
});

test('外殼：認得 map-shots，只有它會用示範種子，並放寬等資料庫的時間', async () => {
  const shell = await read('scripts/e2e/run-e2e.sh');
  assert.match(shell, /flows\|visual\|baseline\|walkthrough\|map-shots/);
  assert.match(shell, /E2E_SEED_DEMO=1/);
  assert.match(shell, /"\$PROJECT" = map-shots/);
  const server = await read('scripts/smoke/pg-socket-server.mjs');
  assert.match(server, /E2E_SEED_DEMO === '1'/);
});

test('Playwright 設定：map-shots 是獨立專案，不依賴登入，不在 npm run e2e 裡', async () => {
  const config = await read('playwright.config.ts');
  assert.match(config, /name: 'map-shots',\s*testMatch: 'map-shots\/\*\.shot\.ts'/);
  const block = config.match(/name: 'map-shots',[\s\S]*?\n    \},/)[0];
  assert.doesNotMatch(block, /dependencies|storageState/);
  assert.doesNotMatch(block, /trace: 'on'|retain-on-failure/, '不留 trace');
  const flows = config.match(/name: 'flows',[\s\S]*?\}/)[0];
  assert.doesNotMatch(flows, /map-shots/);
});

/** 守門測試要求 newContext 明寫 storageState；這裡只放行空的 { cookies: [], origins: [] }，其他值（例如檔案路徑）回傳問題。 */
export function storageStateProblems(source) {
  const problems = [];
  for (const m of source.matchAll(/\bstorageState\b\s*:?\s*([^,}\n]*)/g)) {
    if (m[1].trim() !== 'EMPTY_STORAGE') problems.push(m[0]);
  }
  const def = source.match(/const EMPTY_STORAGE\s*=\s*(\{[^}]*\})/);
  if (!def || !/^\{\s*cookies:\s*\[\s*\],\s*origins:\s*\[\s*\]\s*\}$/.test(def[1])) problems.push('EMPTY_STORAGE 不是空的');
  return problems;
}

test('storageState 判斷：空的放行，檔案路徑與其他值擋下', () => {
  const ok = "const EMPTY_STORAGE = { cookies: [], origins: [] };\nbrowser.newContext({ storageState: EMPTY_STORAGE })";
  assert.deepEqual(storageStateProblems(ok), []);
  assert.notDeepEqual(storageStateProblems(ok.replace('{ storageState: EMPTY_STORAGE }', "{ storageState: 'e2e/.auth/owner.json' }")), []);
  assert.notDeepEqual(storageStateProblems(ok.replace('cookies: []', "cookies: [{ name: 'a' }]")), []);
});

test('截圖的檔案：不登入、不讀驗證碼與密碼，註明加在截圖上而不是改產品畫面', async () => {
  const spec = code(await read('e2e/map-shots/search-map.shot.ts'));
  assert.doesNotMatch(spec, /\/demo\/otp|password|PASSWORD|login|signIn/i);
  assert.deepEqual(storageStateProblems(spec), [], 'storageState 只允許空的 EMPTY_STORAGE（不得帶登入狀態）');
  assert.match(spec, /CAPTION/);
  assert.match(spec, /1440/);
  assert.match(spec, /iPhone/);
  assert.match(spec, /tileProblem/);
  assert.match(spec, /pinProblem/);
  assert.match(spec, /LISTINGS/);
});

test('照片截圖的檔案：前台沒有登入，只有後台那一組登入；登入頁與驗證碼頁不截；不輸出驗證碼；照片取自 repo 的示範照片', async () => {
  const tsCode = (text) => text.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const spec = tsCode(await read('e2e/map-shots/listing-photos.shot.ts'));
  const kit = tsCode(await read('e2e/map-shots/shot-kit.ts'));
  // 每個 newContext 都明寫空的登入狀態；不得帶登入狀態的檔案路徑
  assert.deepEqual(storageStateProblems(spec + '\n' + kit), [], 'storageState 只允許空的 EMPTY_STORAGE');
  // 登入只有一處，而且只在後台那個測試；不到 /login 與 /demo/otp 截圖，也不把它們寫進輸出
  assert.equal([...spec.matchAll(/signIn\(page/g)].length, 1);
  assert.doesNotMatch(spec, /goto\([^)]*(login|otp)/i);
  assert.doesNotMatch(spec + kit, /console\.(log|info|error|warn)\(|process\.stdout/);
  assert.doesNotMatch(spec + kit, /trace|video/i);
  // 色帶、解碼檢查與三個動作的檢查都有接上
  assert.match(kit, /CAPTION/);
  assert.match(kit, /imageProblem/);
  for (const step of ['upload', 'cover', 'remove']) assert.ok(spec.includes(`adminStepProblem('${step}'`), step);
  // 照片是示範照片，不是純色測試圖
  assert.match(spec, /assets\/demo-listing-photos\/ls-\d\d-\d\.jpg/);
  assert.doesNotMatch(spec + kit, /sharp|background:\s*'#/);
  // 前台先拍、後台最後拍：同一個檔案、serial、前台的迴圈在後台的測試之前
  assert.match(spec, /mode: 'serial'/);
  assert.ok(spec.indexOf('for (const variant of') < spec.indexOf('後台刊登照片區的截圖'));
  for (const file of ['front-search', 'front-listing', 'admin-photos-1-before', 'admin-photos-2-uploaded', 'admin-photos-3-cover', 'admin-photos-4-removed']) assert.ok(spec.includes(file), file);
});

test('workflow 檔頭與新行為一致：不再說只開沒有登入的頁面，說明後台那一組登入、驗證碼不存、不留 trace', async () => {
  const text = await read('.github/workflows/map-shots.yml');
  const head = text.slice(0, text.indexOf('name: map-shots'));
  assert.doesNotMatch(head, /只開沒有登入/);
  assert.match(head, /後台/);
  assert.match(head, /驗證碼不印、不存/);
  assert.match(head, /不留 trace/);
  assert.match(head, /測試環境，示範資料/);
  for (const path of ['assets/demo-listing-photos/**', 'e2e/baseline/session.ts', 'e2e/helpers/**', 'src/components/front/**', 'src/components/asset-detail/**', 'src/app/rent/**', 'src/app/properties/**']) {
    assert.ok(text.includes(`'${path}'`), path);
  }
});
