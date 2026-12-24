// #1374：CI 與本機（npm run verify）的 lint 標準一致：有警告就失敗，標準只寫在 package.json 的 lint 指令一處。
// CI 的 `check` 要靠 static 工作的 `npm run lint` 失敗才會失敗；本機 verify 也呼叫同一個 `npm run lint`。
// 兩邊的標準分開（CI 的指令少了 --max-warnings=0、或 verify 自己另帶一份）時，這個測試失敗。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandFor } from './verify-local.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const WARN_FLAG = /--max-warnings(?:=|\s)/;

test('[L1] 標準只寫在 package.json 的 lint 指令：有警告就失敗，而且經過 heavy.sh 排程', () => {
  assert.match(pkg.scripts.lint, /--max-warnings=0\b/);
  assert.match(pkg.scripts.lint, /^scripts\/heavy\.sh lint eslint /);
  assert.equal((pkg.scripts.lint.match(/--max-warnings/g) ?? []).length, 1);
});

test('[L2] CI 的每一個 lint 步驟都是 `npm run lint`，沒有自己的旗標（不另外放寬或另寫一份）', () => {
  const lines = read('.github/workflows/ci-deploy.yml').split('\n');
  const runs = lines.map((l) => l.match(/^\s*(?:-\s+)?run:\s*(.+?)\s*$/)?.[1]).filter((c) => c && /\b(?:lint|eslint)\b/.test(c));
  assert.ok(runs.length >= 1, 'ci-deploy.yml 必須有 lint 步驟');
  assert.deepEqual(runs.filter((c) => c !== 'npm run lint'), []);
});

test('[L3] 本機 verify 的 lint 也呼叫 `npm run lint`，自己不帶 --max-warnings（標準只有一份）', () => {
  for (const step of [{ name: 'lint', files: ['a.ts'] }, { name: 'lint-full' }]) {
    const { cmd, args } = commandFor(step);
    assert.equal(cmd, 'npm');
    assert.deepEqual(args.slice(0, 3), ['run', '--silent', 'lint']);
    assert.ok(!args.some((a) => WARN_FLAG.test(a)), `${step.name}：${args.join(' ')}`);
  }
});

test('[L4] 其他 workflow 與 scripts 的程式都沒有另外寫 --max-warnings：標準只在一處', () => {
  const offenders = [];
  const scan = (dir, accept) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) scan(rel, accept);
      else if (accept(e.name) && WARN_FLAG.test(read(rel))) offenders.push(rel);
    }
  };
  scan('.github/workflows', (n) => n.endsWith('.yml'));
  scan('scripts', (n) => /\.(mjs|sh)$/.test(n) && !n.endsWith('.test.mjs') && !n.endsWith('.test.sh'));
  assert.deepEqual(offenders, []);
});

test('[L5] 說明文件寫的指令也是 `npm run lint`，不再教另外帶旗標', () => {
  assert.match(read('docs/agents/implementing.md'), /\| eslint \| `npm run lint` \|/);
  assert.doesNotMatch(read('docs/agents/implementing.md'), /npm run lint -- --max-warnings/);
  assert.doesNotMatch(read('.claude/skills/front-site-ui/SKILL.md'), /npm run lint -- --max-warnings/);
});
