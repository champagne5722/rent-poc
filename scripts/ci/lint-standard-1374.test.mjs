// #1374：CI 與本機（npm run verify）的 lint 標準一致：有警告就失敗，標準只寫在 package.json 的 lint 指令一處。
// CI 的 `check` 要靠 static 工作的 `npm run lint` 失敗才會失敗；本機 verify 也呼叫同一個 `npm run lint`。
// 兩邊的標準分開（CI 的指令少了 --max-warnings=0、直接呼叫 eslint、verify 自己另帶旗標或 --quiet）時，這個測試失敗。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandFor } from './verify-local.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
// 任何寫法的 --max-warnings：`--max-warnings=0`、`--max-warnings 0`、陣列裡的 '--max-warnings', '0'
const WARN_FLAG = /--max-warnings/;

/** 一個 workflow 檔裡所有 `run:` 的指令行（含 `run: |`、`run: >` 的多行內容），不含空行與註解。 */
function runLines(yaml) {
  const out = [];
  const lines = yaml.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^(\s*)(?:-\s+)?run:\s*(.*?)\s*$/);
    if (!m) continue;
    if (/^[|>][-+]?$/.test(m[2])) {
      const base = m[1].length;
      for (let j = i + 1; j < lines.length; j += 1) {
        const indent = lines[j].match(/^(\s*)/)[1].length;
        if (lines[j].trim() !== '' && indent <= base) break;
        const t = lines[j].trim();
        if (t && !t.startsWith('#')) out.push(t);
      }
    } else if (m[2] && !m[2].startsWith('#')) out.push(m[2]);
  }
  return out;
}

const workflows = () => fs.readdirSync(path.join(root, '.github/workflows')).filter((f) => f.endsWith('.yml')).map((f) => [f, read(`.github/workflows/${f}`)]);

test('[L1] 標準只寫在 package.json 的 lint 指令：整個指令字串是固定的，有警告就失敗，經過 heavy.sh', () => {
  assert.equal(pkg.scripts.lint, 'scripts/heavy.sh lint eslint --max-warnings=0');
});

test('[L2] 所有 workflow 裡碰到 lint 的指令（含多行的 run: |）都只是 `npm run lint`，不直接呼叫 eslint，也沒有自己的旗標', () => {
  const touching = workflows().flatMap(([f, yaml]) => runLines(yaml).filter((c) => /\b(?:lint|eslint)\b/.test(c)).map((c) => [f, c]));
  assert.ok(touching.some(([f, c]) => f === 'ci-deploy.yml' && c === 'npm run lint'), 'ci-deploy.yml 必須有 `npm run lint`');
  assert.deepEqual(touching.filter(([, c]) => c !== 'npm run lint'), []);
});

test('[L2] 解析 run: 的函式看得到多行的內容與直接呼叫 eslint', () => {
  const yaml = ['jobs:', '  a:', '    steps:', '      - run: npm run lint', '      - name: x', '        run: |', '          npm ci', '          npx eslint . --quiet', '      - run: echo done'].join('\n');
  assert.deepEqual(runLines(yaml), ['npm run lint', 'npm ci', 'npx eslint . --quiet', 'echo done']);
});

test('[L3] 本機 verify 傳給 lint 的整組參數就是 `npm run lint`，加任何旗標（--quiet、--max-warnings）都會失敗', () => {
  assert.deepEqual(commandFor({ name: 'lint-full' }), { cmd: 'npm', args: ['run', '--silent', 'lint'], keep: { tail: 2 } });
  const one = commandFor({ name: 'lint', files: ['a.ts', 'b.ts'] });
  assert.equal(one.cmd, 'npm');
  assert.deepEqual(one.args, ['run', '--silent', 'lint', '--', '--no-warn-ignored', 'a.ts', 'b.ts']);
});

test('[L4] 其他 workflow 與 scripts 的程式都沒有另外寫 --max-warnings（含陣列寫法）：標準只在一處', () => {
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
  for (const written of ["'--max-warnings=0'", "'--max-warnings', '0'", '--max-warnings 0']) assert.ok(WARN_FLAG.test(written), written);
});

test('[L5] 說明文件寫的指令也是 `npm run lint`，不再教另外帶旗標', () => {
  assert.match(read('docs/agents/implementing.md'), /\| eslint \| `npm run lint` \|/);
  assert.doesNotMatch(read('docs/agents/implementing.md'), /npm run lint -- --max-warnings/);
  assert.doesNotMatch(read('.claude/skills/front-site-ui/SKILL.md'), /npm run lint -- --max-warnings/);
  assert.doesNotMatch(read('docs/handover/README.md'), /eslint src --max-warnings/);
});
