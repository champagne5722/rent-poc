import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('DATA_DIR', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('沒設 APP_DATA_DIR 時是目前目錄下的 data', async () => {
    vi.stubEnv('APP_DATA_DIR', '');
    vi.resetModules();
    const { DATA_DIR } = await import('./db');
    expect(DATA_DIR).toBe(path.join(process.cwd(), 'data'));
  });

  it('設了 APP_DATA_DIR 就用它（E2E 與冒煙用暫存目錄，結束時整個刪掉）', async () => {
    vi.stubEnv('APP_DATA_DIR', '/tmp/e2e-data-3410');
    vi.resetModules();
    const { DATA_DIR } = await import('./db');
    expect(DATA_DIR).toBe('/tmp/e2e-data-3410');
  });
});
