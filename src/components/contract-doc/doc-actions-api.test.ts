// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { copyContract, downloadSignedFile, fetchPreviewPdf, refetchFiles, sendContract, voidContract } from './doc-actions-api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('voidContract', () => {
  it('送去除前後空白的原因到撤回 API，成功時寫下一步', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { id: 'C1' } }));
    const result = await voidContract('C1', '  金額打錯 ', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/void', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: '金額打錯' }) });
    expect(result).toEqual({ ok: true, message: '合約已撤回。要修改內容，請複製為新草稿' });
  });
  it('API 擋下或簽署服務商失敗時，原文交給畫面；沒有原文寫通用說明；網路中斷寫連線失敗', async () => {
    expect(await voidContract('C1', 'x', async () => json(502, { error: '撤回合約失敗：點點簽暫時無法連線。已排入重試' }))).toEqual({ ok: false, message: '撤回合約失敗：點點簽暫時無法連線。已排入重試' });
    expect(await voidContract('C1', 'x', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '撤回失敗，請再試一次' });
    expect(await voidContract('C1', 'x', async () => { throw new TypeError('fetch failed'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('copyContract', () => {
  it('成功時回新草稿的 ID', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'N1' } }));
    expect(await copyContract('C1', fetcher)).toEqual({ ok: true, message: '已複製為新草稿', newId: 'N1' });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/copy', { method: 'POST' });
  });
  it('409 與網路中斷', async () => {
    expect(await copyContract('C1', async () => json(409, { error: '僅已撤回或已拒簽的合約可複製為新草稿', code: 'contract_not_copyable' }))).toEqual({ ok: false, message: '僅已撤回或已拒簽的合約可複製為新草稿' });
    expect(await copyContract('C1', async () => { throw new TypeError('x'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('refetchFiles（#942）', () => {
  it('打補抓 API；全部成功時回成功與下一步', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { results: [{ kind: 'signed_pdf', ok: true }], files: [] } }));
    expect(await refetchFiles('C1', fetcher)).toEqual({ ok: true, message: '已重新取得簽署服務商保存的文件，可以下載了' });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/files', { method: 'POST' });
  });
  it('部分失敗（207）：寫出失敗的文件名與原因，不當成成功', async () => {
    const out = await refetchFiles('C1', async () => json(207, { data: { results: [{ kind: 'signed_pdf', ok: true }, { kind: 'audit_trail', ok: false, error: '簽署服務商逾時' }], files: [] } }));
    expect(out).toEqual({ ok: false, message: '還有文件沒取回：簽署紀錄檔（簽署服務商逾時）。稍後再試一次' });
  });
  it('API 擋下、沒有原文、網路中斷', async () => {
    expect(await refetchFiles('C1', async () => json(403, { error: '沒有權限' }))).toEqual({ ok: false, message: '沒有權限' });
    expect(await refetchFiles('C1', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '補抓失敗，請再試一次' });
    expect(await refetchFiles('C1', async () => { throw new TypeError('x'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('downloadSignedFile（#942）', () => {
  const pdf = (headers: Record<string, string> = {}) => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'application/pdf', ...headers } });
  it('成功時把檔案交給 save，檔名取自 Content-Disposition', async () => {
    const save = vi.fn();
    const fetcher = vi.fn(async () => pdf({ 'Content-Disposition': 'attachment; filename="signed-C1.pdf"' }));
    expect(await downloadSignedFile('C1', 'signed_pdf', fetcher, save)).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/signed-pdf');
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1]).toBe('signed-C1.pdf');
  });
  it('簽署紀錄檔 走 audit-trail 端點；沒有檔名時用預設檔名', async () => {
    const save = vi.fn();
    const fetcher = vi.fn(async () => pdf());
    await downloadSignedFile('C1', 'audit_trail', fetcher, save);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/audit-trail');
    expect(save.mock.calls[0][1]).toBe('audit-trail.pdf');
  });
  it('409（模擬簽署沒有稽核軌跡檔）與 502：顯示原文，不下載、不跳到 JSON', async () => {
    const save = vi.fn();
    expect(await downloadSignedFile('C1', 'audit_trail', async () => json(409, { error: '這份文件目前沒有 簽署紀錄檔 可提供' }), save)).toEqual({ ok: false, message: '這份文件目前沒有 簽署紀錄檔 可提供' });
    expect(await downloadSignedFile('C1', 'signed_pdf', async () => json(502, { error: '取得已簽 PDF失敗：逾時' }), save)).toEqual({ ok: false, message: '取得已簽 PDF失敗：逾時' });
    expect(save).not.toHaveBeenCalled();
  });
  it('沒有原文與網路中斷', async () => {
    expect(await downloadSignedFile('C1', 'signed_pdf', async () => new Response('x', { status: 500 }), vi.fn())).toEqual({ ok: false, message: '下載失敗，請再試一次' });
    expect(await downloadSignedFile('C1', 'signed_pdf', async () => { throw new TypeError('x'); }, vi.fn())).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('sendContract（#945）', () => {
  it('打送簽 API，body 明寫線上簽署；成功時寫下一步', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { id: 'C1', mock: false, notices: [] } }));
    expect(await sendContract('C1', 'online', fetcher)).toEqual({ ok: true, message: '已送簽，合約進入簽署流程，內容不能再修改' });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'online' }) });
  });
  it('API 擋下：原文交給畫面；欄位沒填齊與審閱期這類 409、400 都一樣', async () => {
    expect(await sendContract('C1', 'online', async () => json(400, { error: '請先完成欄位：月租金' }))).toEqual({ ok: false, message: '請先完成欄位：月租金' });
    expect(await sendContract('C1', 'online', async () => json(409, { error: '契約全文交付後要滿三個曆日才能線上送簽，最早可簽日是 2026-12-23（台北時間 0 點）', code: 'review_period_open' }))).toEqual({
      ok: false,
      message: '契約全文交付後要滿三個曆日才能線上送簽，最早可簽日是 2026-12-23（台北時間 0 點）',
    });
  });
  it('點點簽任務額度用完（429 task_quota_exceeded，#1445）：送簽確認框的錯誤提示顯示原因與最早可再送簽的時間', async () => {
    const sandbox = '點點簽測試環境每 24 小時最多送出 20 份，目前已用完，最早可在 2026/12/25 04:18（台北時間）之後再送簽';
    expect(await sendContract('C1', 'online', async () => json(429, { error: sandbox, code: 'task_quota_exceeded', retry_after_at: '2026-12-24T20:18:00.000Z' }))).toEqual({ ok: false, message: sandbox });
    const noTime = '點點簽測試環境每 24 小時最多送出 20 份，目前已用完，請稍後再試';
    expect(await sendContract('C1', 'online', async () => json(429, { error: noTime, code: 'task_quota_exceeded' }))).toEqual({ ok: false, message: noTime });
    const production = '電子簽署服務的任務額度已用完，請聯絡平台營運者';
    expect(await sendContract('C1', 'online', async () => json(429, { error: production, code: 'task_quota_exceeded' }))).toEqual({ ok: false, message: production });
  });
  it('送簽前檢查不通過（回 reasons）：列出每一條原因，不只寫通用說明', async () => {
    const out = await sendContract('C1', 'online', async () => json(400, { error: '送簽前檢查未通過', reasons: [{ code: 'a', message: '執業人員尚未指派' }, { code: 'b', message: '出租權源已失效' }] }));
    expect(out).toEqual({ ok: false, message: '送簽前檢查未通過：執業人員尚未指派；出租權源已失效' });
  });
  it('紙本簽署：body 明寫 paper，成功時寫列印與上傳掃描檔的下一步', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { id: 'C1', mock: false, method: 'paper', notices: [] } }));
    const out = await sendContract('C1', 'paper', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'paper' }) });
    expect(out).toEqual({ ok: true, message: '已用紙本方式送出。請列印合約，雙方簽章後上傳掃描檔。' });
  });
  it('契約書已送出、附件二沒有送出（#1672）：帶回原因的代碼，文件頁照它寫說明；不認得的代碼忽略', async () => {
    const sent = (code: string) => async () => json(200, { data: { id: 'C1', mock: false, notices: [], consent_failure: '說明', consent_failure_code: code } });
    expect(await sendContract('C1', 'online', sent('consent_source_changed'))).toMatchObject({ ok: true, consentFailure: 'consent_source_changed' });
    expect(await sendContract('C1', 'online', sent('toString'))).not.toHaveProperty('consentFailure');
  });
  it('沒有原文與網路中斷', async () => {
    expect(await sendContract('C1', 'online', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '送簽失敗，請再試一次' });
    expect(await sendContract('C1', 'online', async () => { throw new TypeError('x'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('fetchPreviewPdf（#1118）', () => {
  it('成功時回檔案', async () => {
    const out = await fetchPreviewPdf('C1', async () => new Response(new Uint8Array([1]), { status: 200 }));
    expect(out.ok).toBe(true);
  });
  it('失敗時回畫面提示，不回伺服器的 JSON', async () => {
    const out = await fetchPreviewPdf('C1', async () => json(500, { error: 'boom', stack: 'x' }));
    expect(out).toEqual({ ok: false, message: '預覽 PDF 暫時產不出來，請稍後再試一次' });
    expect(JSON.stringify(out)).not.toContain('boom');
  });
  it('網路中斷', async () => {
    expect(await fetchPreviewPdf('C1', async () => { throw new TypeError('x'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});
