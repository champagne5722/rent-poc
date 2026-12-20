// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { repairExportDownloadUrl, sendRepairExport } from './repair-api';

// 轉租修繕紀錄匯出的呼叫（#1041，後端 #1036）。下載是 GET 連結，寄送是不帶本文的 POST；重寄、沒有收件人等錯誤寫成人看得懂的話。

afterEach(() => vi.unstubAllGlobals());
const mock = (status: number, body: unknown) => {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
};

describe('匯出修繕紀錄', () => {
  it('下載連結', () => {
    expect(repairExportDownloadUrl('C1')).toBe('/api/cases/C1/repairs/export');
  });
  it('寄送：POST，不帶本文，回寄出與失敗人數', async () => {
    const fn = mock(201, { data: { recordCount: 2, sent: 1, failed: 0, fileName: 'x.pdf', sha256: 'h' } });
    const result = await sendRepairExport('C1');
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/cases/C1/repairs/export');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect(result).toEqual({ ok: true, data: { recordCount: 2, sent: 1, failed: 0, fileName: 'x.pdf', sha256: 'h' } });
  });
  it('5 分鐘內重寄回 409：寫已經寄過', async () => {
    mock(409, { error: 'x', code: 'duplicate_export' });
    const result = await sendRepairExport('C1');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('已經寄過');
  });
  it('沒有可寄的承租人、PDF 太大、寄信失敗都有說明', async () => {
    for (const [status, code, part] of [[409, 'no_recipient', '沒有能收到信的承租人'], [413, 'attachment_too_large', '超過'], [502, 'send_failed', '寄信失敗']] as const) {
      mock(status, { error: 'x', code });
      const result = await sendRepairExport('C1');
      if (result.ok) throw new Error('應該失敗');
      expect(result.message, code).toContain(part);
    }
  });
});
