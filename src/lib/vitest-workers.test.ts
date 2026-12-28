import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// PE-RENT-012：不在 CI 時把 vitest 的 worker 開超過上限，必須在任何測試開始前失敗（vitest.config.ts）。
// 這裡用真的設定檔啟動一次 vitest。篩選字串對不到任何測試檔，所以擋不住時會以碼 0 結束，也不會多開 worker。

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const VITEST = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));

function startVitest(env: Record<string, string>, ...args: string[]) {
  const inherited = { ...process.env };
  delete inherited.VITEST_MAX_WORKERS; // CI 的測試工作把它設成 4
  const result = spawnSync(process.execPath, [VITEST, 'run', '--passWithNoTests', 'no-such-test-file', ...args], {
    cwd: ROOT,
    env: { ...inherited, CI: 'false', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

describe('vitest 的 worker 上限', { timeout: 90_000 }, () => {
  it.each([
    ['環境變數', { VITEST_MAX_WORKERS: '3' }, []],
    ['命令列', {}, ['--maxWorkers=3']],
    ['命令列的另一種拼法', {}, ['--max-workers', '4']],
    // Vitest 把 0 當成沒設定，改開「核心數減 1」個
    ['命令列的 0', {}, ['--maxWorkers=0']],
  ])('不在 CI：%s超過範圍，還沒開始跑就失敗並寫明上限與改法', (_name, env, args) => {
    const { status, output } = startVitest(env, ...args);
    expect(status).not.toBe(0);
    expect(output).toContain('本機只能 1 到 2');
    expect(output).toContain('VITEST_MAX_WORKERS');
    expect(output).toContain('--maxWorkers');
    expect(output).not.toContain('No test files'); // 有這行代表已經走到找測試檔
  });

  it.each([
    ['不在 CI、沒有覆寫', {}, []],
    ['不在 CI、剛好等於上限', { VITEST_MAX_WORKERS: '2' }, ['--maxWorkers=2']],
    ['CI 的現行設定（4 個）', { CI: 'true', VITEST_MAX_WORKERS: '4' }, []],
  ])('%s：照跑', (_name, env, args) => {
    const { status, output } = startVitest(env, ...args);
    expect(output).toContain('No test files');
    expect(status).toBe(0);
  });
});
