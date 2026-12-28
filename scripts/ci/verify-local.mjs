// `npm run verify` 與 `npm run verify:full` 的執行部分（#1006）。範圍由 verify-scope.mjs 算，這裡只照範圍執行並彙整結果。
//
// 預設（related）：型別檢查、和這個分支的改動有關的 vitest、整組 node 測試（有任何改動就跑）、改到的 .sh 對應的 shell 測試、改到的檔案的 lint。
// --full：型別檢查、完整測試、完整 lint。本機與 CI 的分工見 docs/agents/implementing.md。
// 任何一項失敗，結束碼非 0；其餘項照樣執行，讓一次看到全部的失敗。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nodeTestFlags } from './node-test-globs.mjs';
import { nodeVersionProblem } from './node-version.mjs';
import { MSG_NONE, computeScope } from './verify-scope.mjs';

const TIMEOUTS = ['--testTimeout=60000', '--hookTimeout=60000'];

// 每個步驟的指令與輸出怎麼縮短。名稱就是 runVerify 傳給執行器的 name。
export function commandFor(step) {
  switch (step.name) {
    case 'typecheck': return { cmd: 'npm', args: ['run', '--silent', 'typecheck'], keep: { tail: 5 } };
    case 'vitest': return { cmd: 'npx', args: ['vitest', 'related', '--run', '--passWithNoTests', ...TIMEOUTS, ...step.files], keep: { grep: /Test Files|Tests |FAIL|No test files/ } };
    case 'node-test': return { cmd: 'node', args: ['--test', ...(step.flags ?? []), ...step.files], keep: { grep: /^# (tests|pass|fail)|^ℹ (tests|pass|fail)|not ok|^\[test-tmp-root\]|^警告：/ } };
    case 'shell-test': return { cmd: 'bash', args: [...step.files], keep: { grep: /^FAIL|通過 \d+，失敗 \d+/ } };
    case 'lint': return { cmd: 'npm', args: ['run', '--silent', 'lint', '--', '--no-warn-ignored', ...step.files], keep: { tail: 5 } };
    case 'test-full': return { cmd: 'npm', args: ['test', '--silent', '--', ...TIMEOUTS], keep: { grep: /Test Files|Tests |FAIL/ } };
    case 'lint-full': return { cmd: 'npm', args: ['run', '--silent', 'lint'], keep: { tail: 2 } };
    default: throw new Error(`不認得的步驟 ${step.name}`);
  }
}

export function shorten(output, keep) {
  const lines = String(output).split('\n').filter((l) => l.trim() !== '');
  return keep.grep ? lines.filter((l) => keep.grep.test(l)) : lines.slice(-keep.tail);
}

const TAIL_LINES = 20;
const tailOf = (text, n) => String(text).split('\n').filter((l) => l.trim() !== '').slice(-n);

/**
 * 把子行程的結果轉成 { status, output }（純函式，測試直接呼叫）。
 * - 子行程被訊號中止或找不到指令時，結束碼視為 1，並寫出原因。
 * - vitest 結束碼 0，輸出卻沒有「Test Files」也沒有「No test files」：視為失敗，不當成通過。
 * - node 測試結束碼 0，輸出卻沒有摘要（`# tests N` 或 `ℹ tests N`）：視為失敗。shell 測試沒有「通過 N，失敗 M」也一樣。
 * - 失敗時印原始輸出的最後 20 行；通過時只印摘要。
 */
export function judge({ step, status, signal, error, stdout, stderr }) {
  const raw = `${stdout ?? ''}\n${stderr ?? ''}`;
  const notes = [];
  let code = status ?? 1;
  if (error) notes.push(`無法執行：${error.message}`);
  if (signal) notes.push(`子行程被訊號 ${signal} 中止`);
  if (code === 0 && (step.name === 'vitest' || step.name === 'test-full') && !/Test Files|No test files/.test(raw)) {
    code = 1;
    notes.push('vitest 沒有印出測試摘要（Test Files），視為失敗');
  }
  if (code === 0 && step.name === 'node-test' && !/^(?:# |ℹ )tests \d+/m.test(raw)) {
    code = 1;
    notes.push('node --test 沒有印出測試摘要（tests N），視為失敗');
  }
  if (code === 0 && step.name === 'shell-test' && !/通過 \d+，失敗 \d+/.test(raw)) {
    code = 1;
    notes.push('shell 測試沒有印出「通過 N，失敗 M」，視為失敗');
  }
  if (code !== 0) {
    // 失敗時先印摘要行（明細很長時摘要不會被最後 20 行截掉），再印最後 20 行
    const summary = shorten(raw, commandFor(step).keep);
    return { status: code, output: [...notes, ...summary, '-- 輸出的最後 20 行 --', ...tailOf(raw, TAIL_LINES)].join('\n') };
  }
  return { status: 0, output: shorten(raw, commandFor(step).keep).join('\n') };
}

/** 真實的執行器：回傳 { status, output }。spawn 可替換，測試用。 */
export function realRun(step, cwd, spawn = spawnSync) {
  // node 測試的旗標（#1457：暫存根目錄的全域設定）從 package.json 讀，和 npm run test:scripts 同一組。
  // 讀不到時照舊跑，但在輸出最前面寫警告：沒有旗標，這次的測試暫存不會被收掉。
  let flags = [];
  let warning = null;
  if (step.name === 'node-test' && !step.flags) {
    try {
      flags = nodeTestFlags(cwd);
    } catch (error) {
      warning = `警告：讀不到 package.json 的 node --test 旗標（${error.message}），這次的測試暫存不會被收掉`;
    }
  }
  const { cmd, args } = commandFor(flags.length > 0 ? { ...step, flags } : step);
  const r = spawn(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const result = judge({ step, status: r.status, signal: r.signal, error: r.error, stdout: r.stdout, stderr: r.stderr });
  return warning ? { ...result, output: [warning, result.output].filter(Boolean).join('\n') } : result;
}

/**
 * 開跑前的檢查：Node 的主版本和 CI 相同回 0；不同時印出原因與一行 RESULT（node-version=1、ran=no），回 1。
 * 相同時印出實際的版本，貼紀錄的人看得到這一輪用的是哪一版。
 */
export function nodePreflight(root, log, version = process.versions.node) {
  const problem = nodeVersionProblem(root, version);
  if (!problem) {
    log(`== node v${version}（和 CI 的主版本相同）`);
    return 0;
  }
  for (const line of problem) log(line);
  log('RESULT mode=none node-version=1 ran=no');
  return 1;
}

/** run(step) → { status, output }。回傳結束碼。 */
export function runVerify({ full, scope, run, log }) {
  const rc = {};
  let testsRan = false;
  const step = (name, label, extra = {}) => {
    log(`== ${label}`);
    // 結果的名稱：shell 測試每個檔各自一筆（shell-test-heavy），後一個通過不會蓋掉前一個失敗
    const key = name === 'shell-test' ? `shell-test-${path.basename(extra.files[0]).replace(/\.test\.sh$/, '')}` : name;
    const r = run({ name, ...extra });
    if (r.output) log(r.output);
    rc[key] = r.status;
    return r;
  };
  step('typecheck', 'typecheck');
  if (full) {
    step('test-full', 'test（完整）');
    testsRan = true;
    step('lint-full', 'lint（完整）');
  } else {
    if (scope.message) log(scope.message);
    for (const reason of scope.reasons) log(`  - ${reason}`);
    if (scope.vitestFiles.length > 0) {
      const r = step('vitest', `test（有關的 ${scope.vitestFiles.length} 個檔）`, { files: scope.vitestFiles });
      if (r.status === 0 && /No test files/.test(r.output ?? '')) log(MSG_NONE);
      else testsRan = true;
    }
    if (scope.nodeGlobs.length > 0) {
      testsRan = true;
      step('node-test', 'node --test（整組）', { files: scope.nodeGlobs });
    }
    for (const file of scope.shellTests) {
      testsRan = true;
      step('shell-test', `shell 測試（${file}）`, { files: [file] });
    }
    if (scope.lintAll) step('lint-full', 'lint（完整：改到 lint 規則）');
    else if (scope.lintFiles.length > 0) step('lint', `lint（改到的 ${scope.lintFiles.length} 個檔）`, { files: scope.lintFiles });
    else log('== lint：沒有改到要檢查的檔');
  }
  const failed = Object.entries(rc).filter(([, s]) => s !== 0).map(([n]) => n);
  // ran：有沒有真的跑到測試。完成檢查看這個欄位，沒跑到測試的 verify 不記成測試通過（#1006）
  log(`RESULT mode=${full ? 'full' : scope.mode} ${Object.entries(rc).map(([n, s]) => `${n}=${s}`).join(' ')} ran=${testsRan ? 'yes' : 'no'}`);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const full = process.argv.includes('--full');
  // Node 的主版本和 CI 不同時不跑（#1721）：跑完也不能當成通過，先擋下，不白跑一小時
  const exitCode = nodePreflight(root, (l) => console.log(l));
  if (exitCode !== 0) process.exit(exitCode);
  const scope = full ? null : await computeScope(root);
  const run = (step) => realRun(step, root);
  process.exit(runVerify({ full, scope, run, log: (l) => console.log(l) }));
}
