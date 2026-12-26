// #1688 的測試：知識庫的建置檢查。圖冊頁面少了一樣內容時，docs/km/scripts/sync.mjs 必須失敗。
// 把目前的圖冊與知識庫的設定複製到暫存資料夾，拿掉一樣，再執行。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COPIED = ['docs/design-atlas', 'docs/adr', 'docs/km/scripts', 'docs/km/src/designs.json', 'docs/km/src/reports.json', 'scripts/hooks/skill-flow/atlas-digest.mjs'];

function build(change = (page) => page) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-sync-1688-'));
  for (const p of COPIED) fs.cpSync(path.join(REPO, p), path.join(dir, p), { recursive: true });
  const skill = path.join(dir, 'skill');
  fs.mkdirSync(path.join(skill, 'templates'), { recursive: true });
  fs.writeFileSync(path.join(skill, 'templates/long-report.css'), '');
  const file = path.join(dir, 'docs/design-atlas/index.html');
  const page = fs.readFileSync(file, 'utf8');
  const changed = change(page);
  fs.writeFileSync(file, changed);
  const r = spawnSync(process.execPath, [path.join(dir, 'docs/km/scripts/sync.mjs')], { encoding: 'utf8', env: { ...process.env, HTML_EFFECTIVENESS_DIR: skill } });
  return { r, dir, changed: changed !== page };
}

test('#1688 知識庫的建置：目前的圖冊通過，全貌圖、分類說明、下一步與每一筆更新紀錄都帶過去', () => {
  const { r, dir } = build();
  assert.equal(r.status, 0, r.stderr);
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'docs/km/src/generated/atlas.json'), 'utf8'));
  const log = fs.readFileSync(path.join(dir, 'docs/design-atlas/index.html'), 'utf8').split('<ul class="log">')[1].split('</ul>')[0];
  assert.equal(data.updates.length, log.split('<li>').length - 1);
  assert.match(data.overview, /^<svg/);
  assert.ok(data.next.length > 0 && data.rule && data.cats.every((c) => c.about));
});

for (const [name, change, message] of [
  ['全貌圖', (p) => p.replace('<svg class="dg"', '<svg class="x"'), /讀不到全貌圖/],
  ['全貌圖裡的一張圖', (p) => p.replace(/<svg class="dg"[\s\S]*?<\/svg>/, (svg) => svg.replaceAll('D-26', '')), /D-26 不在全貌圖/],
  ['分類說明', (p) => p.replace('<li><b><a href="#flow">', '<li><b><a>'), /讀不到分類「工作流程」的說明/],
  ['下一步', (p) => p.replaceAll('class="item-title"', 'class="x"'), /讀不到「下一步」/],
  ['一筆更新紀錄的日期', (p) => p.replace(/<li><time>[^<]*<\/time>/, '<li>'), /更新紀錄有讀不到的項目/],
]) {
  test(`#1688 知識庫的建置：圖冊頁面少了${name}時失敗`, () => {
    const { r, changed } = build(change);
    assert.ok(changed, '假操作沒有改到頁面');
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
  });
}
