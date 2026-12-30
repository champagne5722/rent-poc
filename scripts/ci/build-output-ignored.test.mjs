// 開發伺服器與建置的輸出不得進版本控管（#1709）：裡面有本機路徑與當次產生的一次性金鑰，而這個 repo 是公開的。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const ignored = (path) => spawnSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: root }).status === 0;

test('.gitignore 擋住每一種輸出目錄', () => {
  const smoke = /^DIST=(\S+)$/m.exec(readFileSync(new URL('scripts/smoke/run-smoke.sh', root), 'utf8'))?.[1].replace('$PORT', '3471');
  assert.equal(smoke, '.next-smoke-3471');
  for (const dir of ['.next', '.next-preview', '.next-e2e-3410', smoke]) assert.ok(ignored(`${dir}/dev/trace`), `${dir} 沒有被 .gitignore 擋住`);
  assert.equal(ignored('src/app/layout.tsx'), false);
});

test('版本控管裡沒有輸出目錄的檔', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter((path) => /^\.next(-|\/|$)/.test(path));
  assert.deepEqual(tracked, [], '改法：git rm -r --cached <目錄>');
});
