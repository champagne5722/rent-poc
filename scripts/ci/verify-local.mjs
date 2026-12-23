// `npm run verify` 與 `npm run verify:full` 的執行部分（#1006）。範圍由 verify-scope.mjs 算，這裡只照範圍執行並彙整結果。
//
// 預設（related）：型別檢查、和這個分支的改動有關的測試、改到的檔案的 lint。
// --full：型別檢查、完整測試、完整 lint。本機不要求跑，CI 會跑（見 docs/agents/implementing.md）。
// 任何一項失敗，結束碼非 0；其餘項照樣執行，讓一次看到全部的失敗。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MSG_NONE, computeScope } from './verify-scope.mjs';

const TIMEOUTS = ['--testTimeout=60000', '--hookTimeout=60000'];

// 每個步驟的指令與輸出怎麼縮短。名稱就是 runVerify 傳給執行器的 name。
export function commandFor(step) {
  switch (step.name) {
    case 'typecheck': return { cmd: 'npm', args: ['run', '--silent', 'typecheck'], keep: { tail: 5 } };
    case 'vitest': return { cmd: 'npx', args: ['vitest', 'related', '--run', '--passWithNoTests', ...TIMEOUTS, ...step.files], keep: { grep: /Test Files|Tests |FAIL|No test files/ } };
    case 'node-test': return { cmd: 'node', args: ['--test', ...step.files], keep: { grep: /^# (tests|pass|fail)|^ℹ (tests|pass|fail)|not ok/ } };
    case 'lint': return { cmd: 'npm', args: ['run', '--silent', 'lint', '--', '--max-warnings=0', '--no-warn-ignored', ...step.files], keep: { tail: 5 } };
    case 'test-full': return { cmd: 'npm', args: ['test', '--silent', '--', ...TIMEOUTS], keep: { grep: /Test Files|Tests |FAIL/ } };
    case 'lint-full': return { cmd: 'npm', args: ['run', '--silent', 'lint', '--', '--max-warnings=0'], keep: { tail: 2 } };
    default: throw new Error(`不認得的步驟 ${step.name}`);
  }
}

export function shorten(output, keep) {
  const lines = String(output).split('\n').filter((l) => l.trim() !== '');
  return keep.grep ? lines.filter((l) => keep.grep.test(l)) : lines.slice(-keep.tail);
}

/** 真實的執行器：回傳 { status, output }。 */
export function realRun(step, cwd) {
  const { cmd, args, keep } = commandFor(step);
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const status = r.status ?? 1;
  return { status, output: shorten(`${r.stdout ?? ''}\n${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}`, keep).join('\n') };
}

/** run(step) → { status, output }。回傳結束碼。 */
export function runVerify({ full, scope, run, log }) {
  const rc = {};
  const step = (name, label, extra = {}) => {
    log(`== ${label}`);
    const r = run({ name, ...extra });
    if (r.output) log(r.output);
    rc[name] = r.status;
    return r;
  };
  step('typecheck', 'typecheck');
  if (full) {
    step('test-full', 'test（完整）');
    step('lint-full', 'lint（完整）');
  } else {
    if (scope.message) log(scope.message);
    for (const reason of scope.reasons) log(`  - ${reason}`);
    if (scope.vitestFiles.length > 0) {
      const r = step('vitest', `test（有關的 ${scope.vitestFiles.length} 個檔）`, { files: scope.vitestFiles });
      if (r.status === 0 && /No test files/.test(r.output ?? '')) log(MSG_NONE);
    }
    if (scope.nodeTests.length > 0) step('node-test', `node --test（${scope.nodeTests.length} 個檔）`, { files: scope.nodeTests });
    if (scope.lintFiles.length > 0) step('lint', `lint（改到的 ${scope.lintFiles.length} 個檔）`, { files: scope.lintFiles });
    else log('== lint：沒有改到要檢查的檔');
  }
  const failed = Object.entries(rc).filter(([, s]) => s !== 0).map(([n]) => n);
  log(`RESULT mode=${full ? 'full' : scope.mode} ${Object.entries(rc).map(([n, s]) => `${n}=${s}`).join(' ')}`);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const full = process.argv.includes('--full');
  const scope = full ? null : await computeScope(root);
  const run = (step) => realRun(step, root);
  process.exit(runVerify({ full, scope, run, log: (l) => console.log(l) }));
}
