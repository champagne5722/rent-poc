import { describe, expect, it } from 'vitest';
import { dottedsignEnvironment } from '../dottedsign';
import { ulidOf } from '../test-ids';
import { createDottedSignProvider, type DottedSignRequest } from './dottedsign-adapter';
import { createMockProvider } from './mock-adapter';
import type { SignableDocument, Signer } from './provider';
import {
  AUTOMATION_TASK_THRESHOLD,
  computeTaskQuota,
  SANDBOX_TASK_LIMIT,
  TaskQuotaExceeded,
  taskQuotaMessage,
} from './task-quota';

// #1445：點點簽沙盒每 24 小時只能建立 20 個簽署任務。額度以點點簽的任務清單（GET /v1/sign_tasks/list）的建立時間為準。
// 清單的參數照 dottedsign-api 的定義：status=all、sort_type=created_at、order_by=desc、per_page 上限 20、page 從 1 起；
// 回應是 { data: { total_pages, current_page, tasks: [{ created_at（秒） }] } }。

const NOW = new Date('2026-12-24T12:47:00Z');
const sec = (d: Date) => Math.floor(d.getTime() / 1000);
const minutesAgo = (n: number) => sec(new Date(NOW.getTime() - n * 60_000));

/** 假的任務清單：依建立時間新到舊分頁，每頁 per_page 筆。記下每次請求的路徑。 */
function fakeList(createdAt: number[], { perPage = 20 } = {}) {
  const sorted = [...createdAt].sort((a, b) => b - a);
  const paths: string[] = [];
  const request: DottedSignRequest = async (path) => {
    paths.push(path);
    const url = new URL(path, 'https://api.sandbox.dottedsign.com');
    if (url.pathname !== '/v1/sign_tasks/list') throw new Error(`沒有預期的請求：${path}`);
    const page = Number(url.searchParams.get('page') ?? '1');
    const totalPages = Math.max(1, Math.ceil(sorted.length / perPage));
    const tasks = sorted.slice((page - 1) * perPage, page * perPage).map((t, i) => ({ task_id: 1000 + i, file_name: '不得外流.pdf', created_at: t }));
    return { data: { total_count: sorted.length, current_page: page, total_pages: totalPages, tasks } };
  };
  return { request, paths };
}

describe('額度的計算（computeTaskQuota）', () => {
  it('往回 24 小時剛好 20 個：已用 20、上限 20，下一份釋出時間是第 20 新的任務建立時間加 24 小時', () => {
    // 第 20 新（最舊）的任務在 23 小時前建立，所以 1 小時後釋出
    const created = Array.from({ length: 20 }, (_, i) => minutesAgo(i * 60 + 23 * 60 - 19 * 60));
    const oldest = Math.min(...created);
    const quota = computeTaskQuota(created, NOW);
    expect(quota).toMatchObject({ applicable: true, used: 20, limit: SANDBOX_TASK_LIMIT });
    expect(quota.applicable && quota.nextReleaseAt).toBe(new Date((oldest + 24 * 3600) * 1000).toISOString());
  });

  it('不足 20 個時，下一份釋出時間是 null（現在就可以送）', () => {
    const quota = computeTaskQuota([minutesAgo(5), minutesAgo(60)], NOW);
    expect(quota).toMatchObject({ applicable: true, used: 2, limit: 20, nextReleaseAt: null });
  });

  it('超過 24 小時的任務不算', () => {
    const quota = computeTaskQuota([minutesAgo(10), minutesAgo(24 * 60 + 1), minutesAgo(48 * 60)], NOW);
    expect(quota).toMatchObject({ used: 1 });
  });

  it('每一份的釋出時間由舊到新列出，只有時間，給自動流程算「低於門檻」的時間', () => {
    const quota = computeTaskQuota([minutesAgo(30), minutesAgo(90)], NOW);
    expect(quota.applicable && quota.releaseTimes).toEqual([
      new Date((minutesAgo(90) + 24 * 3600) * 1000).toISOString(),
      new Date((minutesAgo(30) + 24 * 3600) * 1000).toISOString(),
    ]);
  });

  it('自動流程的門檻是 12（保留至少 8 份給人用）', () => {
    expect(AUTOMATION_TASK_THRESHOLD).toBe(12);
    expect(SANDBOX_TASK_LIMIT - AUTOMATION_TASK_THRESHOLD).toBeGreaterThanOrEqual(8);
  });
});

describe('點點簽沙盒的額度查詢（adapter 的 taskQuota）', () => {
  it('照任務清單的定義查：status=all、依建立時間新到舊、每頁 20 筆', async () => {
    const { request, paths } = fakeList([minutesAgo(1)]);
    const provider = createDottedSignProvider({ request, clientSecret: 's', environment: 'sandbox', now: () => NOW });
    await provider.taskQuota!();
    const url = new URL(paths[0], 'https://x');
    expect(url.pathname).toBe('/v1/sign_tasks/list');
    expect(Object.fromEntries(url.searchParams)).toEqual({ status: 'all', sort_type: 'created_at', order_by: 'desc', per_page: '20', page: '1' });
  });

  it('第一頁 20 筆都在 24 小時內時翻下一頁，遇到超過 24 小時的就停', async () => {
    const created = [...Array.from({ length: 23 }, (_, i) => minutesAgo(i * 10 + 1)), minutesAgo(25 * 60), minutesAgo(26 * 60)];
    const { request, paths } = fakeList(created);
    const provider = createDottedSignProvider({ request, clientSecret: 's', environment: 'sandbox', now: () => NOW });
    const quota = await provider.taskQuota!();
    expect(quota).toMatchObject({ applicable: true, used: 23 });
    expect(paths).toHaveLength(2);
  });

  it('回應只有數字與時間：不含任務內容、檔名或任務編號', async () => {
    const { request } = fakeList([minutesAgo(1), minutesAgo(2)]);
    const provider = createDottedSignProvider({ request, clientSecret: 's', environment: 'sandbox', now: () => NOW });
    const text = JSON.stringify(await provider.taskQuota!());
    expect(text).not.toContain('不得外流');
    expect(text).not.toContain('1000');
    expect(Object.keys(await provider.taskQuota!()).sort()).toEqual(['applicable', 'limit', 'nextReleaseAt', 'releaseTimes', 'used']);
  });

  it('正式環境回不適用，不查清單', async () => {
    const { request, paths } = fakeList([minutesAgo(1)]);
    const provider = createDottedSignProvider({ request, clientSecret: 's', environment: 'production', now: () => NOW });
    expect(await provider.taskQuota!()).toEqual({ applicable: false });
    expect(paths).toHaveLength(0);
  });

  it('模擬簽署沒有額度查詢（模組回不適用）', () => {
    expect(createMockProvider({}).taskQuota).toBeUndefined();
  });

  it('清單的任務沒有建立時間時丟例外，不當成額度足夠', async () => {
    const request: DottedSignRequest = async () => ({ data: { total_pages: 1, tasks: [{ task_id: 1 }] } });
    const provider = createDottedSignProvider({ request, clientSecret: 's', environment: 'sandbox', now: () => NOW });
    await expect(provider.taskQuota!()).rejects.toThrow();
  });
});

describe('點點簽的環境由 DOTTEDSIGN_API_BASE 決定', () => {
  it('沒設或是沙盒的網址是沙盒，其他是正式環境', () => {
    expect(dottedsignEnvironment({})).toBe('sandbox');
    expect(dottedsignEnvironment({ DOTTEDSIGN_API_BASE: 'https://api.sandbox.dottedsign.com' })).toBe('sandbox');
    expect(dottedsignEnvironment({ DOTTEDSIGN_API_BASE: 'https://api.dottedsign.com' })).toBe('production');
  });
});

describe('任務額度用完時的訊息（over_task_usage）', () => {
  it('台北時間的午夜寫 00:00，不是 24:00（時間格式與 src/lib/ownership/format.ts 一致）', () => {
    expect(taskQuotaMessage('sandbox', '2026-12-24T16:00:00.000Z')).toBe('點點簽測試環境每 24 小時最多送出 20 份，目前已用完，最早可在 2026/12/25 00:00（台北時間）之後再送簽');
    expect(taskQuotaMessage('sandbox', '2026-12-24T15:59:00.000Z')).toContain('2026/12/24 23:59（台北時間）');
  });

  const document: SignableDocument = { fileName: '合約', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 595.28, height: 841.89 } };
  const signers: Signer[] = [{ role: 'party_b', name: '王租客', email: 'tenant@example.com', signatureFields: [{ id: 'f1', signer: 'party_b', page: 0, x: 0, y: 0, w: 0.1, h: 0.1 }] }];
  const OVER = '點點簽 API /v1/sign_tasks 失敗（403）：{"error_code":403032,"error_message":"over task usage","error_key":"over_task_usage"}';

  /** 建立任務回 403 over_task_usage，任務清單回 created。 */
  function overUsage(created: number[] | 'broken', environment: 'sandbox' | 'production' = 'sandbox') {
    const list = created === 'broken' ? null : fakeList(created);
    const request: DottedSignRequest = async (path, init) => {
      if (path === '/v1/sign_tasks' && init?.method === 'POST') throw new Error(OVER);
      if (!list) throw new Error('點點簽 API /v1/sign_tasks/list 失敗（500）：{}');
      return list.request(path, init);
    };
    return createDottedSignProvider({ request, clientSecret: 's', environment, now: () => NOW });
  }

  it('沙盒：丟 TaskQuotaExceeded，訊息寫上限與最早可再送簽的台北時間，不含點點簽的原始回應', async () => {
    // 最舊的一份在 2026-12-24 12:00Z 建立 → 2026-12-25 12:00Z（台北 20:00）釋出
    const created = [sec(new Date('2026-12-24T12:00:00Z')), ...Array.from({ length: 19 }, (_, i) => minutesAgo(i + 1))];
    const error = await overUsage(created).createTask({ subject: { type: 'contract', id: ulidOf(1) }, document, signers }).catch((e) => e);
    expect(error).toBeInstanceOf(TaskQuotaExceeded);
    expect(error.message).toBe('點點簽測試環境每 24 小時最多送出 20 份，目前已用完，最早可在 2026/12/25 20:00（台北時間）之後再送簽');
    expect(error.message).not.toContain('403032');
    expect(error.nextReleaseAt).toBe('2026-12-25T12:00:00.000Z');
  });

  it('沙盒但查不到釋出時間：只寫前半句與「請稍後再試」', async () => {
    const error = await overUsage('broken').createTask({ subject: { type: 'contract', id: ulidOf(1) }, document, signers }).catch((e) => e);
    expect(error).toBeInstanceOf(TaskQuotaExceeded);
    expect(error.message).toBe('點點簽測試環境每 24 小時最多送出 20 份，目前已用完，請稍後再試');
  });

  it('正式環境：寫「請聯絡平台營運者」，不寫沙盒的數字，也不查清單', async () => {
    const error = await overUsage([], 'production').createTask({ subject: { type: 'contract', id: ulidOf(1) }, document, signers }).catch((e) => e);
    expect(error).toBeInstanceOf(TaskQuotaExceeded);
    expect(error.message).toBe('電子簽署服務的任務額度已用完，請聯絡平台營運者');
    expect(error.message).not.toContain('20');
  });

  it('其他建立任務的錯誤照舊丟原本的錯誤', async () => {
    const request: DottedSignRequest = async () => {
      throw new Error('點點簽 API /v1/sign_tasks 失敗（500）：{"error_key":"internal"}');
    };
    const error = await createDottedSignProvider({ request, clientSecret: 's', environment: 'sandbox' }).createTask({ subject: { type: 'contract', id: ulidOf(1) }, document, signers }).catch((e) => e);
    expect(error).not.toBeInstanceOf(TaskQuotaExceeded);
    expect(error.message).toContain('500');
  });

  it('訊息的組法', () => {
    expect(taskQuotaMessage('production', null)).toBe('電子簽署服務的任務額度已用完，請聯絡平台營運者');
    expect(taskQuotaMessage('sandbox', null)).toBe('點點簽測試環境每 24 小時最多送出 20 份，目前已用完，請稍後再試');
  });
});
