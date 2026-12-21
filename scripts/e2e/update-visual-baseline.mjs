#!/usr/bin/env node
// 把 CI 產生的展示站截圖候選圖放進基準位置（#1132）。
//
// 用法：npm run e2e:baseline:update -- <run id> [--force]
//   1. 用 gh 下載這次 CI 執行的產物 design-system-screenshots（要有 gh 登入）。
//   2. 取出 design-system-baseline-*.png（1 倍候選圖），依 scripts/e2e/visual-baseline-map.mjs 放到基準位置。
//   3. 新的頁直接加入。內容會變的頁（已有基準而且圖不同）預設拒絕覆蓋，列出哪些頁會變，什麼都不寫；
//      看過圖、確認新的樣子是對的，才加 --force。
// 基準只能取自 CI（Linux 字型）：run id 必須是 CI 的執行。說明在 docs/agents/ui.md「展示站的截圖基準」。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EXPECTED_BASELINES, planBaselineUpdate } from './visual-baseline-map.mjs';

const ARTIFACT = 'design-system-screenshots';

function listPngs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listPngs(full));
    else if (name.endsWith('.png')) out.push(full);
  }
  return out;
}

const args = process.argv.slice(2);
const force = args.includes('--force');
const runId = args.find((a) => /^\d+$/.test(a));
if (!runId) {
  console.error('用法：npm run e2e:baseline:update -- <run id> [--force]');
  process.exit(64);
}

const tmp = mkdtempSync(join(tmpdir(), 'design-system-baseline-'));
try {
  execFileSync('gh', ['run', 'download', runId, '-n', ARTIFACT, '-D', tmp], { stdio: ['ignore', 'inherit', 'inherit'] });
  const candidates = new Map(listPngs(tmp).filter((f) => f.split('/').pop().startsWith('design-system-baseline-')).map((f) => [f.split('/').pop(), readFileSync(f)]));
  if (candidates.size === 0) {
    console.error(`run ${runId} 的產物 ${ARTIFACT} 沒有候選圖（design-system-baseline-*.png）。這次執行可能還沒有截圖比對，或測試在拍圖前就失敗了。`);
    process.exit(1);
  }
  const plan = planBaselineUpdate(candidates, (path) => (existsSync(path) ? readFileSync(path) : null));
  const found = new Set([...plan.add, ...plan.change, ...plan.same].map((p) => p.page));
  const absent = Object.entries(EXPECTED_BASELINES).flatMap(([theme, names]) => names.map((n) => `${theme}/${n}`)).filter((p) => !found.has(p));
  if (plan.unknown.length) console.log(`略過（不在預期清單）：${plan.unknown.join('、')}`);
  if (absent.length) console.log(`產物裡沒有這些頁的候選圖：${absent.join('、')}`);
  if (plan.change.length && !force) {
    console.error(`拒絕覆蓋：這些頁的基準會變（共 ${plan.change.length} 頁）。沒有寫入任何檔案。`);
    for (const item of plan.change) console.error(`  ${item.page}（${item.dest}）`);
    console.error('看過候選圖、確認新的樣子是對的，才加 --force 重跑。');
    process.exit(1);
  }
  for (const item of [...plan.add, ...plan.change]) {
    mkdirSync(dirname(item.dest), { recursive: true });
    writeFileSync(item.dest, item.content);
  }
  console.log(`新增 ${plan.add.length} 頁、覆蓋 ${plan.change.length} 頁、沒有變 ${plan.same.length} 頁。`);
  for (const item of plan.add) console.log(`  新增 ${item.page}`);
  for (const item of plan.change) console.log(`  覆蓋 ${item.page}`);
  if (absent.length) process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
