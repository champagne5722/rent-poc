// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadRepairExport, repairExportDownloadUrl, sendRepairExport } from './repair-api';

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

describe('下載修繕紀錄 PDF（#1107）：用 fetch，錯誤顯示原因而不是跳出 JSON', () => {
  it('成功：回檔案與檔名', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('%PDF', { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename*=UTF-8''%E4%BF%AE%E7%B9%95.pdf" } })));
    const result = await downloadRepairExport('C1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.fileName).toBe('修繕.pdf');
      expect(await result.data.blob.text()).toBe('%PDF');
    }
  });
  it('沒有檔名標頭：用預設檔名', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 200 })));
    const result = await downloadRepairExport('C1');
    if (!result.ok) throw new Error('應該成功');
    expect(result.data.fileName).toBe('修繕紀錄.pdf');
  });
  it('409 與 404：顯示原因文字', async () => {
    mock(409, { error: 'raw', code: 'no_records' });
    const a = await downloadRepairExport('C1');
    if (a.ok) throw new Error('應該失敗');
    expect(a.message).toContain('還沒有修繕紀錄');
    expect(a.message).not.toContain('{');
    mock(404, { error: 'not found' });
    const b = await downloadRepairExport('C1');
    if (b.ok) throw new Error('應該失敗');
    expect(b.message).toContain('目前無法操作');
  });
  it('本文讀到一半斷線：回失敗，不拋例外', async () => {
    const broken = { ok: true, status: 200, headers: new Headers(), blob: async () => { throw new Error('reset'); } };
    vi.stubGlobal('fetch', vi.fn(async () => broken));
    const result = await downloadRepairExport('C1');
    expect(result.ok).toBe(false);
  });
  it('網路失敗：有說明', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const result = await downloadRepairExport('C1');
    expect(result.ok).toBe(false);
  });
});
