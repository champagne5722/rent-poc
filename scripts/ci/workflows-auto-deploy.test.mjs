// workflow 靜態檢查（#1245）：自動更新示範站的觸發、開關、併發與每個工作的權限。
// 前例：workflows-secret.test.mjs。不解析 YAML，只用文字比對，所以不需要套件。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { MAX_WAIT_MINUTES } from './auto-deploy-demo.mjs';

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const text = code(await read('.github/workflows/auto-deploy-demo.yml'));
const ci = code(await read('.github/workflows/ci-deploy.yml'));
// 一個工作的內容：從它的名稱到下一個同層的名稱
const jobOf = (source, name) => source.slice(source.indexOf('\njobs:')).split(/\n(?= {2}[\w-]+:\n)/).find((part) => part.startsWith(`  ${name}:\n`));
const permissionsOf = (job) => Object.fromEntries([...job.match(/\n {4}permissions:\n((?: {6}.+\n)+)/)[1].matchAll(/(\S+): (\S+)/g)].map((m) => [m[1], m[2]]));

test('只由 dev 的 ci-deploy 跑完觸發，名稱與 ci-deploy 相同', () => {
  const name = ci.match(/^name: (.+)$/m)[1];
  assert.match(text, new RegExp(`workflow_run:\\n {4}workflows: \\[${name}\\]\\n {4}types: \\[completed\\]\\n {4}branches: \\[dev\\]\\n`));
  assert.doesNotMatch(text, /^ {2}(push|pull_request|pull_request_target|schedule|workflow_dispatch|issues|issue_comment):/m);
});

test('開關：只有 AUTO_DEPLOY_DEMO 是 true 才開始，後面的工作都靠第一個工作', () => {
  assert.match(jobOf(text, 'promote'), /\n {4}if: \$\{\{ vars\.AUTO_DEPLOY_DEMO == 'true' && github\.event\.workflow_run\.event == 'push' \}\}\n/);
  assert.match(jobOf(text, 'deploy'), /needs: promote\n {4}if: \$\{\{ needs\.promote\.outputs\.sha != '' \}\}/);
  assert.match(jobOf(text, 'report'), /if: \$\{\{ always\(\) && \(needs\.promote\.result == 'failure' \|\| needs\.promote\.result == 'cancelled' \|\| needs\.deploy\.result == 'failure' \|\| needs\.deploy\.result == 'cancelled'\) \}\}/);
});

test('整條流程一次只跑一個，不取消執行中的，也不和部署共用群組', () => {
  assert.match(text, /\nconcurrency:\n {2}group: .+\n {2}cancel-in-progress: false\n/);
  assert.doesNotMatch(text, /group: deploy-demo/);
});

test('權限：預設沒有，每個工作只拿自己要用的', () => {
  assert.match(text, /\npermissions: \{\}\n/);
  assert.deepEqual(permissionsOf(jobOf(text, 'promote')), { contents: 'write', actions: 'read' });
  assert.deepEqual(permissionsOf(jobOf(text, 'deploy')), { contents: 'read', actions: 'write' });
  assert.deepEqual(permissionsOf(jobOf(text, 'report')), { contents: 'read', issues: 'write' });
});

test('不使用任何 GitHub secret、不登入 GCP、不強制推送、不補示範資料', () => {
  assert.doesNotMatch(text, /secrets\.|id-token|google-github-actions|--force|demo-backfill/);
});

test('只有推送的工作留下 git 憑證，而且取得 dev 的完整歷史', () => {
  assert.match(jobOf(text, 'promote'), /ref: dev\n {10}fetch-depth: 0/);
  for (const name of ['deploy', 'report']) assert.match(jobOf(text, name), /persist-credentials: false/, name);
});

test('等待的工作逾時比腳本的等待上限長，容得下前面一次補資料加它的驗收，且不超過 GitHub 的 360 分鐘（#1340）', () => {
  const limit = Number(jobOf(text, 'deploy').match(/timeout-minutes: (\d+)/)[1]);
  // 補資料工作 180 + 驗收 50 + 自己的檢查 30、部署 20、驗收 50、補資料啟動 5 = 335
  assert.ok(MAX_WAIT_MINUTES >= 335, String(MAX_WAIT_MINUTES));
  assert.ok(limit > MAX_WAIT_MINUTES + 5, `${limit}`);
  assert.ok(limit < 360, `${limit}`);
});

test('外部的值只經環境變數傳入，run 裡沒有 ${{ }}', () => {
  for (const line of text.split('\n').filter((l) => /\brun:/.test(l))) assert.doesNotMatch(line, /\$\{\{/, line);
});

test('ci-deploy 能從 demo 手動啟動，而且驗收與部署的工作名稱沒變', () => {
  assert.match(ci, /\n {2}workflow_dispatch:/);
  for (const name of ['check', 'image', 'deploy', 'acceptance']) assert.ok(jobOf(ci, name), name);
});

test('文件：寫明開關、打開與關閉的指令、打開前要有使用者本人的同意與記錄位置', async () => {
  const doc = await read('docs/deployment.md');
  const start = doc.indexOf('### 自動更新示範站（#1245）');
  assert.ok(start > 0);
  const section = doc.slice(start, doc.indexOf('\n### ', start + 5));
  assert.match(section, /gh variable set AUTO_DEPLOY_DEMO --body true/);
  assert.match(section, /gh variable set AUTO_DEPLOY_DEMO --body false/);
  assert.match(section, /使用者本人的同意/);
  assert.match(section, /#1245/);
  assert.match(section, /截至 2026-12-21，還沒有取得使用者本人的同意/);
  assert.match(section, /預設分支/);
});

test('會被略過的執行（非 push、開關關閉）各自一組，不取代排隊中的更新', () => {
  const start = jobOf(text, 'promote').match(/\n {4}if: \$\{\{ (.+) \}\}\n/)[1];
  const group = text.match(/\n {2}group: (.+)\n/)[1];
  // 進共用群組的條件和 promote 的開始條件是同一個式子，其餘的執行用自己的執行編號
  assert.equal(group, `\${{ (${start}) && 'auto-deploy-demo' || format('auto-deploy-demo-skipped-{0}', github.run_id) }}`);
});
