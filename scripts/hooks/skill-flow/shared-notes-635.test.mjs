// #635 的守門測試：被版本控制的檔案不得指到已停用的共用筆記。規格是 #625。
// 查的是共用筆記的資料夾名稱，範圍是 git ls-files 列出的檔案。
// 中文的「共用筆記」一詞不擋，因為說明文件會描述它已停用。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
// 資料夾名稱用片段組出來，這個測試檔自己不含完整名稱，所以不需要列進允許清單。
const FOLDER = ['rent', 'poc', 'notes'].join('-');

/**
 * 允許清單：逐檔列出，每個檔一句理由。不得用整個資料夾當例外。
 * 這些檔案含資料夾名稱，是因為它們在斷言「沒有指到共用筆記」。
 */
const ALLOWED = {
  'scripts/hooks/skill-flow/design-atlas-627.test.mjs': '斷言圖冊說明檔與頁面來源檔不含資料夾名稱。',
  'scripts/hooks/skill-flow/env-docs-626.test.mjs': '斷言環境文件與實作環境文件不含資料夾名稱。',
  'scripts/hooks/skill-flow/eval-runner.test.mjs': '斷言評估程式沒有寫死資料夾名稱。',
};

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
  return out.split('\0').filter((f) => f && fs.existsSync(path.join(root, f)));
}

test('被版本控制的檔案不含共用筆記的資料夾名稱，允許清單以外的檔都不得出現', () => {
  const hits = [];
  for (const f of trackedFiles()) {
    const buf = fs.readFileSync(path.join(root, f));
    if (buf.includes(0)) continue; // 二進位檔
    if (buf.toString('utf8').includes(FOLDER) && !(f in ALLOWED)) hits.push(f);
  }
  assert.deepEqual(hits, [], `這些檔案指到共用筆記：${hits.join('、')}`);
});

test('允許清單的每個檔都存在、含資料夾名稱，而且寫了理由', () => {
  for (const [f, why] of Object.entries(ALLOWED)) {
    assert.ok(why.length >= 8, `${f} 缺理由`);
    assert.ok(read(f).includes(FOLDER), `${f} 已不含資料夾名稱，請從允許清單移除`);
  }
});

test('一份舊的交接文件不再指到共用筆記的清單', () => {
  const t = read('docs/handover/line-c.md');
  assert.ok(!t.includes('line-c-spec-handover'));
  assert.ok(!t.includes('共用筆記'));
});

test('評估題的說明與統計指令的說明不再拿共用筆記當例子', () => {
  assert.ok(!read('scripts/hooks/skill-flow/eval-format.md').includes('共用筆記'));
  for (const p of ['scripts/hooks/skill-flow/gate-stats.mjs', 'scripts/hooks/skill-flow/README.md']) {
    assert.ok(!/封存在 repo 外的筆記資料夾/.test(read(p)), p);
  }
  assert.ok(read('scripts/hooks/skill-flow/eval-format.md').includes('放在 repo 外'));
});
