// 刊登照片的畫面測試（#1326）的 workflow 與接線的靜態檢查。不解析 YAML，只做文字比對，和 workflows-walkthrough.test.mjs 同一做法。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const WORKFLOW = '.github/workflows/listing-photos.yml';
const SPEC = 'e2e/flows/listing-photos.e2e.ts';

test('照片 workflow：只有手動與限定路徑的 PR 兩種啟動方式，不是必要檢查也不排程', async () => {
  const text = code(await read(WORKFLOW));
  assert.match(text, /^\s{2}workflow_dispatch:/m);
  assert.match(text, /^ {2}pull_request:\n {4}paths:/m);
  assert.doesNotMatch(text, /^\s{2}(push|schedule|workflow_call):/m);
  assert.doesNotMatch(text, /^ {4}branches:/m);
});

test('照片 workflow：不需要密碼或 GCP 登入，不引用 secret，不對示範站執行', async () => {
  const text = code(await read(WORKFLOW));
  assert.doesNotMatch(text, /id-token: write/);
  assert.doesNotMatch(text, /google-github-actions/);
  assert.doesNotMatch(text, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(text, /DEMO_VERIFY|WALK_TARGET/);
});

test('照片 workflow：用既有的起站外殼只跑這一個流程檔，並把截圖目錄交給測試', async () => {
  const text = code(await read(WORKFLOW));
  assert.match(text, /scripts\/e2e\/run-e2e\.sh flows e2e\/flows\/listing-photos\.e2e\.ts/);
  assert.match(text, /LISTING_PHOTOS_OUT: listing-photos-out/);
});

test('照片 workflow：只上傳截圖，保存期限不超過 3 天；不上傳 trace、e2e-results 與伺服器 log（內含登入驗證碼）', async () => {
  const text = code(await read(WORKFLOW));
  const upload = text.slice(text.indexOf('upload-artifact'));
  assert.match(upload, /listing-photos-out/);
  assert.doesNotMatch(upload, /e2e-results|e2e-logs|\.log/);
  assert.doesNotMatch(text, /--trace|E2E_TMP/);
  const days = Number(upload.match(/retention-days:\s*(\d+)/)?.[1]);
  assert.ok(days >= 1 && days <= 3, `保存期限 ${days} 天`);
});

test('照片 workflow 的 paths 涵蓋後台元件、前台元件與頁面、照片的 API、資料層與測試檔自己', async () => {
  const text = code(await read(WORKFLOW));
  for (const path of [
    SPEC,
    'e2e/helpers/**',
    'scripts/e2e/**',
    'src/components/asset-detail/ListingPhotos.tsx',
    'src/components/asset-detail/ListingSection.tsx',
    'src/components/front/**',
    'src/app/rent/**',
    'src/app/api/listings/**',
    'src/app/api/rent/photos/**',
    'src/lib/listings/**',
    'src/lib/file-store/**',
    'db/migrations/*listing*',
    'src/components/asset-detail/AssetDetailNext.tsx',
    'src/components/inspection/photo-check.ts',
    'src/app/properties/[id]/**',
    'src/lib/asset-detail/**',
    'src/lib/front/**',
    '.github/workflows/listing-photos.yml',
  ]) assert.ok(text.includes(`'${path}'`), path);
});

test('測試逾時不超過 workflow 逾時（扣掉安裝與建置的 15 分鐘）', async () => {
  const spec = await read(SPEC);
  const ms = Number(spec.match(/test\.setTimeout\((\d+(?:_\d+)*)\)/)?.[1].replaceAll('_', ''));
  const minutes = Number((await read(WORKFLOW)).match(/timeout-minutes:\s*(\d+)/)[1]);
  assert.ok(ms > 0, '找不到 test.setTimeout');
  assert.ok(ms / 1000 <= (minutes - 15) * 60, `測試逾時 ${ms / 1000} 秒，workflow 只有 ${minutes} 分鐘`);
});

test('流程檔是 flows 專案的一份子，照片由程式產生，不下載外部圖片，也沒有用 API 代替畫面的被測動作', async () => {
  const text = code(await read(SPEC));
  assert.match(await read('playwright.config.ts'), /testMatch: 'flows\/\*\.e2e\.ts'/);
  assert.doesNotMatch(text, /https?:\/\/(?!tiles\.openfreemap\.org)/, '不得下載外部圖片');
  assert.match(text, /sharp\(\{ create:/);
  // 上傳、換封面、移除與下架都不得呼叫 API；準備資料只用 properties/.../listing 與 publish
  assert.doesNotMatch(text, /request\.(post|put|delete)\([^)]*(photos|cover|unlist)/);
  for (const action of ['setInputFiles', '設為封面', '移除', '下架', '發布']) assert.ok(text.includes(action), action);
});

test('流程檔不輸出密碼、驗證碼或簽署連結', async () => {
  assert.doesNotMatch(code(await read(SPEC)), /console\.(log|info|error)\(/);
});
