// #1365 用程式產生的語料：執行方式 × 版本 × 子指令與旗標 × 包裝，與「只是文字提到」的情境。
// 預期值由和判斷程式無關的小型預言函式算出（執行方式決定版本是否合格，子指令與旗標決定是否在清單裡）。
// 驗收：該擋的漏掉 0、該接受的被擋 0、只是文字卻被處理 0。
import assert from 'node:assert/strict';
import test from 'node:test';
import { FS, ROOT, verdict } from './shadcn-kit-1365.mjs';

/** 子指令與旗標：[參數, 在清單內嗎]。在 /proj、固定版本下的預期。 */
const ARGS = [
  ['add button', true], ['add button card dialog', true], ['add button --dry-run', true], ['add button --diff button.tsx', true], ['add button --view', true],
  ['add button -y', true], ['add button --yes --silent', true], ['add button -c src/components/reui/official', true], ['add @shadcn/button -ys', true], ['add sidebar-07 -p components', true],
  ['info', true], ['info --json', true], ['docs button', true], ['docs button dialog --json', true], ['search @shadcn -q table', true], ['search -t ui -l 5', true], ['list @shadcn', true],
  ['view @shadcn/button', true], ['preset resolve', true], ['preset decode abc', true], ['preset url abc', true], ['--version', true], ['-v', true], ['--help', true], ['add --help', true], ['init --help', true],
  ['init', false], ['init --preset base-nova', false], ['init -y -d', false], ['create', false], ['apply abc', false], ['apply abc --only theme', false], ['apply --preset abc', false],
  ['add button --overwrite', false], ['add button -o', false], ['add button -yo', false], ['add button -oy', false], ['add button -so', false], ['add -o button', false], ['add button --overwrite --dry-run', false],
  ['add --all', false], ['add -a', false], ['add -ya', false], ['add button -sa', false], ['add --all --yes', false], ['add button --all', false],
  ['add font-inter', false], ['add index', false], ['add theme-blue', false], ['add style', false], ['add button font-geist', false], ['add @shadcn/theme-x', false], ['add theme.json', false], ['add @a/x.json', false], ['add @acme/card', true], ['add fonts', true],
  ['add', false], ['add https://x.dev/r/a.json', false], ['add ./a.json', false], ['add button --bogus', false], ['add button -c /elsewhere', false], ['add button -c ..', false],
  ['build', false], ['migrate icons', false], ['mcp init', false], ['registry add @a', false], ['eject', false], ['diff button', false], ['preset apply abc', false], ['search --bogus', false], ['--bogus', false],
];

/** 執行方式：[名稱, 範本（%V 換成套件寫法、%A 換成參數）, 版本寫法的表：[寫法, 本機/寫版本的預期合格] ]。 */
const LAUNCH = [
  ['npx', 'npx %V %A', [['shadcn', true], ['--no-install shadcn', true], ['shadcn@4.24.1', true], ['-y shadcn@4.24.1', true], ['--yes shadcn@4.24.1', true], ['--yes --no-install shadcn', true], ['shadcn@latest', false], ['shadcn@canary', false], ['--no-install shadcn@latest', false], ['shadcn@4', false], ['shadcn@4.25.0', false], ['shadcn@^4.24.1', false], ['shadcn-ui@latest', false], ['shadcn-ui', false]]],
  // 其他執行方式認出是在執行 shadcn 就擋下（訊息給 npx --no-install shadcn），不論版本與子指令
  ['npx -p/-c', 'npx %V %A', [['-p shadcn@4.24.1 shadcn', false], ['--package=shadcn@4.24.1 shadcn', false], ['--prefix /tmp shadcn@4.24.1', false]]],
  ['npm exec', 'npm exec %V %A', [['-- shadcn', false], ['-- shadcn@4.24.1', false], ['--package=shadcn@4.24.1 -- shadcn', false]]],
  ['pnpm dlx', 'pnpm dlx %V %A', [['shadcn@4.24.1', false], ['shadcn@latest', false], ['shadcn', false]]],
  ['yarn dlx', 'yarn dlx %V %A', [['shadcn@4.24.1', false], ['shadcn', false]]],
  ['bunx', 'bunx %V %A', [['shadcn@4.24.1', false], ['--bun shadcn@4.24.1', false], ['shadcn', false]]],
  ['pnpx', 'pnpx %V %A', [['shadcn@4.24.1', false]]],
  ['pnpm exec', 'pnpm exec shadcn %A', [['', false]]],
  ['yarn exec', 'yarn exec shadcn %A', [['', false]]],
  ['bin', '%V %A', [['./node_modules/.bin/shadcn', false], ['node_modules/.bin/shadcn', false], [`${ROOT}/node_modules/.bin/shadcn`, false], ['/usr/local/bin/shadcn', false], ['shadcn', false]]],
  ['node', 'node %V %A', [['node_modules/shadcn/dist/index.js', false], ['/tmp/x/node_modules/shadcn/dist/index.js', false]]],
];

/** 包裝：回傳新的指令，或 null（這個指令放不進這個包裝）。transparent 為 false 的包裝一律擋下。 */
const WRAP = [
  ['原樣', (c) => c, true],
  ['前面串接', (c) => `echo start && ${c}`, true],
  ['後面串接', (c) => `${c} ; echo done`, true],
  ['管線', (c) => `${c} 2>&1 | head -5`, true],
  ['cd 進專案', (c) => `cd ${ROOT} && ${c}`, true],
  ['子殼層', (c) => `(${c})`, true],
  ['群組', (c) => `{ ${c}; }`, true],
  ['命令替換', (c) => `echo $(${c})`, true],
  ['引號內的命令替換', (c) => (c.includes('"') ? null : `echo "$(${c})"`), true],
  ['反引號', (c) => (c.includes('`') ? null : `echo \`${c}\``), true],
  ['變數接著執行', (c) => `X=1; ${c}`, true],
  ['環境變數前綴', (c) => `npm_config_cache=/tmp/c ${c}`, true],
  ['if 區塊', (c) => `if true; then ${c}; fi`, true],
  ['for 區塊', (c) => `for i in 1 2; do ${c}; done`, true],
  ['或', (c) => `false || ${c}`, true],
  ['背景', (c) => `${c} &`, true],
  ['換行', (c) => `echo a\n${c}\necho b`, true],
  ['反斜線換行', (c) => c.replace(/ /, ' \\\n  '), true],
  ['sh -c', (c) => (c.includes("'") ? null : `sh -c '${c}'`), true],
  ['bash -lc', (c) => (/["$`]/.test(c) ? null : `bash -lc "${c}"`), true],
  ['zsh -c 雙層', (c) => (/["$`']/.test(c) ? null : `bash -c "sh -c '${c}'"`), true],
  ['eval', (c) => (c.includes("'") ? null : `eval '${c}'`), true],
  ['env', (c) => `env A=1 ${c}`, true],
  ['sudo', (c) => `sudo ${c}`, true],
  ['time', (c) => `time ${c}`, true],
  ['timeout', (c) => `timeout 60 ${c}`, true],
  ['heredoc 給 bash', (c) => `bash <<EOF\n${c}\nEOF`, true],
  ['管線給 sh', (c) => (c.includes("'") ? null : `echo '${c}' | sh`), true],
  ['here-string', (c) => (c.includes("'") ? null : `bash <<< '${c}'`), true],
  ['xargs', (c) => `echo x | xargs ${c}`, false],
  ['script', (c) => `script -q /dev/null ${c}`, false],
  ['flock', (c) => `flock /tmp/l ${c}`, false],
  ['docker run', (c) => `docker run --rm node ${c}`, false],
  ['ssh', (c) => `ssh host ${c}`, false],
  ['find 兩個 -exec', (c) => `find . -maxdepth 1 -exec echo {} \\; -exec ${c} \\;`, false],
  ['xargs --arg-file', (c) => `xargs --arg-file list.txt ${c}`, false],
  ['xargs sh -c', (c) => (c.includes("'") ? null : `echo x | xargs -I{} sh -c '${c}'`), false],
  ['find -exec sh -c', (c) => (c.includes("'") ? null : `find . -maxdepth 1 -exec sh -c '${c}' \\;`), false],
  ['find -exec', (c) => `find . -maxdepth 1 -exec ${c} \\;`, false],
];

function* cases() {
  for (const [launcher, template, versions] of LAUNCH) {
    for (const [v, versionOk] of versions) {
      for (const [args, argsOk] of ARGS) {
        const command = template.replace('%V', v).replace('%A', args).replace(/ +/g, ' ').trim();
        for (const [wrapName, wrap, transparent] of WRAP) {
          // 逐字找執行程式的包裝（script、flock、docker、ssh）認不得 `shadcn --bogus`（旗標不在清單裡的裸 shadcn，和 `grep shadcn` 分不開），README 的限制
          if (['script', 'flock', 'docker run', 'ssh'].includes(wrapName) && v === 'shadcn' && args.startsWith('--bogus')) continue;
          const wrapped = wrap(command);
          if (wrapped === null) continue;
          const expected = transparent ? (versionOk && argsOk ? 'allow' : 'block') : 'block';
          yield { launcher, wrapName, command: wrapped, expected };
        }
      }
    }
  }
}

/** 只是文字的情境。 */
const TEXT = [
  (c) => `echo '${c}'`, (c) => `echo "${c}"`, (c) => `printf '%s\\n' '${c}'`, (c) => `grep -rn '${c}' docs`, (c) => `rg "${c}" .`,
  (c) => `git commit -m "${c}"`, (c) => `git commit -m "#1365 說明：${c}"`, (c) => `gh issue comment 1365 -b "${c}"`, (c) => `gh pr create --title t --body '${c}'`,
  (c) => `cat > /tmp/note.md <<'EOF'\n${c}\nEOF`, (c) => `cat <<EOF > docs/x.md\n${c}\nEOF`, (c) => `tee /tmp/n.txt <<'EOF'\n${c}\nEOF`, (c) => `echo "${c}" >> /tmp/n.txt`,
  (c) => `git commit -m "$(cat <<'EOF'\n#1365 擋下\n\n${c}\nEOF\n)"`, (c) => `gh issue comment 1 --body-file - <<'EOF'\n${c}\nEOF`, (c) => `grep -n shadcn package.json # ${c}`,
  (c) => `git log --grep="${c}"`, (c) => `git ls-files | xargs grep -n '${c}'`, (c) => `docker exec c grep -n '${c}' f`, (c) => `ssh host grep -n '${c}' f`, (c) => `xargs --arg-file l grep -n '${c}'`, (c) => `find src -name x -exec grep -n '${c}' {} +`, (c) => `git ls-files | xargs -I{} grep -l "${c}" {}`, (c) => `ls .claude/skills/shadcn && echo '${c}'`, (c) => `# ${c}\nls`,
];
const TEXT_SAMPLES = ARGS.flatMap(([args]) => [`npx shadcn@latest ${args}`, `npx --no-install shadcn ${args}`, `pnpm dlx shadcn@latest ${args}`, `./node_modules/.bin/shadcn ${args}`]).filter((c) => !/['"`$]/.test(c));

test('語料：執行方式 × 版本 × 子指令 × 包裝，該擋的漏掉 0、該接受的被擋 0', (t) => {
  let total = 0;
  const missed = [];
  const wrongBlock = [];
  const counts = { allow: 0, block: 0 };
  for (const k of cases()) {
    total += 1;
    const r = verdict(k.command);
    const got = r.kind === 'block' ? 'block' : r.kind;
    counts[k.expected] += 1;
    if (k.expected === 'block' && got !== 'block') missed.push(`${k.launcher}/${k.wrapName}: ${k.command}`);
    if (k.expected === 'allow' && got !== 'allow') wrongBlock.push(`${k.launcher}/${k.wrapName}: ${k.command} => ${got} ${r.reason ?? ''}`);
  }
  t.diagnostic(`語料 ${total} 筆（預期接受 ${counts.allow}、預期擋下 ${counts.block}）；漏掉 ${missed.length}；誤擋 ${wrongBlock.length}`);
  assert.ok(total >= 10000, `語料太少：${total}`);
  assert.deepEqual(missed.slice(0, 10), [], `該擋的漏掉 ${missed.length}`);
  assert.deepEqual(wrongBlock.slice(0, 10), [], `該接受的被擋 ${wrongBlock.length}`);
});

test('語料：不在專案內執行（cwd 在專案外）：沒寫版本一律擋下，寫固定版本的唯讀指令接受', (t) => {
  let n = 0;
  for (const [args, argsOk] of ARGS) {
    const noVersion = verdict(`npx shadcn ${args}`, { cwd: '/elsewhere' });
    const noInstall = verdict(`npx --no-install shadcn ${args}`, { cwd: '/elsewhere' });
    assert.equal(noVersion.kind, 'block', `npx shadcn ${args}`);
    assert.equal(noInstall.kind, 'block', `npx --no-install shadcn ${args}`);
    const pinned = verdict(`npx shadcn@4.24.1 ${args}`, { cwd: '/elsewhere' });
    // 唯讀與說明的指令在專案外也接受；add 需要專案內的 components.json，專案外一律擋下
    const readOnly = argsOk && (!args.startsWith('add ') || args.includes('--help'));
    assert.equal(pinned.kind, readOnly ? 'allow' : 'block', `npx shadcn@4.24.1 ${args} => ${pinned.kind} ${pinned.reason ?? ''}`);
    n += 3;
  }
  t.diagnostic(`專案外 ${n} 筆`);
});

test('語料：檔案狀態不符（鎖定檔、node_modules、package.json 版本）時，沒寫版本的本機執行一律擋下，寫固定版本的不受影響', () => {
  for (const fsName of ['lockMismatch', 'installedOther', 'unpinned', 'noPin']) {
    for (const [args, argsOk] of ARGS.filter(([a]) => a === 'info' || a === 'docs button' || a === 'add button --dry-run')) {
      const local = verdict(`npx shadcn ${args}`, { fsx: FS[fsName] });
      assert.equal(local.kind, 'block', `${fsName} npx shadcn ${args}`);
      const bin = verdict(`./node_modules/.bin/shadcn ${args}`, { fsx: FS[fsName] });
      assert.equal(bin.kind, 'block', `${fsName} bin ${args}`);
      assert.ok(argsOk);
    }
  }
  // 寫了版本的不看鎖定檔與 node_modules
  assert.equal(verdict('npx shadcn@4.24.1 info', { fsx: FS.lockMismatch }).kind, 'allow');
  assert.equal(verdict('npx shadcn@4.24.1 info', { fsx: FS.notInstalled }).kind, 'allow');
});

test('語料：只是文字提到（echo、grep、rg、commit 訊息、gh 留言本文、寫檔的 heredoc）處理 0 筆', (t) => {
  let total = 0;
  const handled = [];
  for (const sample of TEXT_SAMPLES) {
    for (const make of TEXT) {
      const command = make(sample);
      total += 1;
      const r = verdict(command);
      if (r.kind !== 'none') handled.push(`${r.kind} ${r.reason ?? ''}: ${command.replace(/\n/g, '⏎')}`);
    }
  }
  t.diagnostic(`文字語料 ${total} 筆；被處理 ${handled.length}`);
  assert.ok(total >= 1000, `文字語料太少：${total}`);
  assert.deepEqual(handled.slice(0, 10), [], `只是文字卻被處理 ${handled.length}`);
});

test('語料：文字語料的每一句，直接執行時都有被擋下或接受（沒有被當成文字漏掉）', () => {
  const missed = TEXT_SAMPLES.filter((c) => verdict(c).kind === 'none');
  assert.deepEqual(missed.slice(0, 10), []);
});

// ---------- 執行呼叫語料：呼叫函式 × 引號種類 × 開頭 ----------
test('語料：不認得的程式裡的執行呼叫（函式 × 引號 × 開頭），該擋的漏掉 0；說明文件字串不處理', (t) => {
  const python = [(q) => `os.system(${q})`, (q) => `subprocess.run(${q}, shell=True)`, (q) => `os.popen(${q})`, (q) => `subprocess.check_output(${q}, shell=True)`];
  const node = [(q) => `execSync(${q})`, (q) => `execFileSync(${q})`, (q) => `spawnSync(${q}, { shell: true })`, (q) => `spawn(${q}, { shell: true })`];
  const pyQuotes = ["'", '"', '"'.repeat(3), "'".repeat(3)];
  const jsQuotes = ["'", '"', '`'];
  const heads = ['npx shadcn@latest init', ' npx shadcn@latest init', '\nnpx shadcn@latest init', '(cd x && npx shadcn@latest init)', '  \n  npx --no-install shadcn add button --overwrite', '$NPX shadcn@latest init', './node_modules/.bin/shadcn init'];
  const missed = [];
  let total = 0;
  const check = (command) => {
    total += 1;
    if (verdict(command).kind !== 'block') missed.push(command.replace(/\n/g, '⏎'));
  };
  for (const call of python) for (const q of pyQuotes) for (const h of heads) check(`python3 - <<'E'\nimport os, subprocess\n${call(`${q}${h}${q}`)}\nE`);
  for (const call of python) for (const h of heads) check(`python3 - <<'E'\nimport os, subprocess\nNPX = 'npx'\n${call(`f"{NPX} ${h.trim()}"`)}\nE`);
  for (const call of node) for (const q of jsQuotes) for (const h of heads) check(`node <<'EOF'\nconst { execSync, execFileSync, spawnSync, spawn } = require('child_process');\n${call(`${q}${h}${q}`)}\nEOF`);
  // 放在 bash -c 的雙引號裡：引號前有反斜線
  const inline = heads.filter((x) => !/[$"\n]/.test(x));
  for (const call of python) for (const h of inline) check(`python3 -c "import os, subprocess; ${call(`\\"${h}\\"`)}"`);
  for (const call of node) for (const h of inline) check(`node -e "const { execSync, execFileSync, spawnSync, spawn } = require('child_process'); ${call(`\\"${h}\\"`)}"`);
  t.diagnostic(`執行呼叫語料 ${total} 筆；漏掉 ${missed.length}`);
  assert.ok(total >= 250, `語料太少：${total}`);
  assert.deepEqual(missed.slice(0, 8), [], `該擋的漏掉 ${missed.length}`);
  // 說明文件字串：引號後面接的是標點或說明，不是指令的開頭
  const docs = ["print('| execSync(`、`exec @ARGV` shadcn npx 說明')", "print('os.system(`、subprocess.` 與 shadcn npx 都只是文字')", 'print("| `os.system(` | shadcn |")'];
  for (const d of docs) assert.equal(verdict(`python3 - <<'E'\n${d}\nE`).kind, 'none', d);
});
