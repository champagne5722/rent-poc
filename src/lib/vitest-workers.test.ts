import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// PE-RENT-012：不在 CI 時把 vitest 的 worker 開超過上限，必須在任何測試開始前失敗（vitest.config.ts）。
// 這裡真的啟動 vitest。篩選字串對不到任何測試檔，所以擋不住時也不會多開 worker。

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const VITEST = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));

// 探針設定：沿用真的設定檔，只多印出 Vitest 最後生效的數量；PROBE_CONFIG_WORKERS 模擬設定檔直接寫別的值。
const DIR = mkdtempSync(path.join(tmpdir(), 'vitest-workers-'));
const PROBE = path.join(DIR, 'probe.config.mts');
writeFileSync(PROBE, `
import base from ${JSON.stringify(path.join(ROOT, 'vitest.config.ts'))};
const forced = process.env.PROBE_CONFIG_WORKERS;
const probe = { name: 'probe', configureVitest: ({ project }) => console.log('生效的數量=' + project.config.maxWorkers + '; watch=' + project.vitest.config.watch) };
export default { ...base, plugins: [probe, ...(base.plugins ?? [])], test: { ...base.test, ...(forced ? { maxWorkers: Number(forced) } : {}) } };
`);
afterAll(() => rmSync(DIR, { recursive: true, force: true }));

function startVitest(env: Record<string, string>, command: 'run' | 'watch', ...args: string[]) {
  const inherited = { ...process.env };
  delete inherited.VITEST_MAX_WORKERS; // CI 的測試工作把它設成 4
  const child = spawn(process.execPath, [VITEST, command, '--passWithNoTests', 'no-such-test-file', ...args], {
    cwd: ROOT,
    env: { ...inherited, CI: 'false', ...env },
    timeout: 60_000,
  });
  return new Promise<{ status: number | null; output: string }>((resolve) => {
    let output = '';
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      // watch 模式放行後會一直等檔案變動，看到它找完測試檔就收掉
      if (command === 'watch' && output.includes('No test files found')) child.kill();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('close', (status) => resolve({ status, output }));
  });
}

function expectRefused({ status, output }: { status: number | null; output: string }) {
  expect(status).toBe(1);
  expect(output).toContain('本機只能 1 到 2');
  expect(output).toContain('VITEST_MAX_WORKERS');
  expect(output).toContain('--maxWorkers');
  expect(output).not.toContain('No test files'); // 有這行代表已經走到找測試檔
}

// Vitest 用同一個函式把百分比換成數量
const CPUS = availableParallelism();

describe('vitest 的 worker 上限', { timeout: 90_000 }, () => {
  it.each<[string, Record<string, string>, string[], number, boolean]>([
    ['沒有覆寫', {}, [], 2, false],
    ['環境變數超過', { VITEST_MAX_WORKERS: '3' }, [], 3, true],
    ['命令列超過', {}, ['--maxWorkers=3'], 3, true],
    ['命令列的另一種拼法超過', {}, ['--max-workers', '4'], 4, true],
    // Vitest 把 0 當成沒設定，改開「核心數減 1」個
    ['命令列的 0', {}, ['--maxWorkers=0'], 0, true],
    ['設定檔直接寫超過上限', { PROBE_CONFIG_WORKERS: '3' }, [], 3, true],
    ['百分比換算後是 1', {}, ['--maxWorkers=1%'], 1, false],
    ['百分比換算後是全部核心', {}, ['--maxWorkers=100%'], CPUS, CPUS > 2],
    ['環境變數 4 蓋過命令列的 2', { VITEST_MAX_WORKERS: '4' }, ['--maxWorkers=2'], 4, true],
    ['環境變數 1 蓋過命令列的 4', { VITEST_MAX_WORKERS: '1' }, ['--maxWorkers=4'], 1, false],
    ['CI 的現行設定', { CI: 'true', VITEST_MAX_WORKERS: '4' }, [], 4, false],
  ])('run：%s', async (_name, env, args, effective, refused) => {
    const result = await startVitest(env, 'run', '--config', PROBE, ...args);
    expect(result.output).toContain(`生效的數量=${effective}; watch=false`);
    if (refused) {
      expectRefused(result);
      expect(result.output).toContain(`是 ${effective}，`);
    } else {
      expect(result.output).toContain('No test files');
      expect(result.status).toBe(0);
    }
  });

  it('watch：超過上限一樣在開始前失敗', async () => {
    const result = await startVitest({}, 'watch', '--config', PROBE, '--maxWorkers=4');
    expect(result.output).toContain('生效的數量=4; watch=true');
    expectRefused(result);
  });

  it('watch：沒有覆寫時照跑', async () => {
    const { output } = await startVitest({}, 'watch', '--config', PROBE);
    expect(output).toContain('生效的數量=2; watch=true');
    expect(output).toContain('No test files');
    expect(output).not.toContain('本機只能');
  });

  it.each(['0', '50%'])('環境變數是 %s：訊息一樣寫明上限與改法', async (value) => {
    const result = await startVitest({ VITEST_MAX_WORKERS: value }, 'run');
    expectRefused(result);
    expect(result.output).toContain(`收到 "${value}"`);
  });

  it('不經探針，直接用設定檔也擋得住', async () => {
    expectRefused(await startVitest({}, 'run', '--maxWorkers=3'));
  });
});
