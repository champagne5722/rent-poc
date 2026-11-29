import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAPER_HOST_ERRORS } from '@/lib/labels/paper-signing-labels';
import { readPaperStatus, reissueSeatLink, revokeConfirmationLink, uploadPaperScan } from './paper-signing-api';

// 紙本簽署業者端 API 的呼叫（MIL-250 畫面段甲）：路徑、請求本文、錯誤對應。fetch 用假的。

function respond(status: number, body: unknown) {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

afterEach(() => vi.unstubAllGlobals());

describe('讀狀態', () => {
  it('GET paper-signing，回傳 data', async () => {
    const fetchMock = respond(200, { data: { stage: 'awaiting_scan' } });
    vi.stubGlobal('fetch', fetchMock);
    const result = await readPaperStatus('C1');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/contracts/C1/paper-signing');
    expect(fetchMock.mock.calls[0][1].method).toBe('GET');
    expect(result).toEqual({ ok: true, data: { stage: 'awaiting_scan' } });
  });

  it('線上送簽的合約回 409 not_paper_task，保留狀態碼與碼', async () => {
    vi.stubGlobal('fetch', respond(409, { error: '原文', code: 'not_paper_task' }));
    const result = await readPaperStatus('C1');
    expect(result).toEqual({ ok: false, status: 409, code: 'not_paper_task', message: PAPER_HOST_ERRORS.not_paper_task });
  });

  it('網路失敗：status 是 0，不丟例外', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const result = await readPaperStatus('C1');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(0);
      expect(result.message).toContain('無法連線');
    }
  });

  it('回應不是 JSON：用狀態碼的文字', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 500 })));
    const result = await readPaperStatus('C1');
    expect(result).toMatchObject({ ok: false, status: 500, code: null });
  });
});

describe('上傳掃描檔', () => {
  it('multipart 帶檔案、簽署日、三項聲明與聲明的版本', async () => {
    const fetchMock = respond(201, { data: { paper_signing_id: 'P1', signed_on: '2026-11-29', scan: { byte_size: 5, sha256: 'x' }, links: [], warnings: [] } });
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['%PDF-'], 'scan.pdf', { type: 'application/pdf' });
    const result = await uploadPaperScan('C1', { file, signedOn: '2026-11-29', declarationVersion: 'paper-declaration-v1' });
    expect(result.ok).toBe(true);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/contracts/C1/paper-signing');
    expect(init.method).toBe('POST');
    const form = init.body as FormData;
    expect((form.get('file') as File).name).toBe('scan.pdf');
    expect(form.get('signed_on')).toBe('2026-11-29');
    expect(form.get('declared_scan_complete')).toBe('true');
    expect(form.get('declared_counterparty_informed')).toBe('true');
    expect(form.get('declared_authorized')).toBe('true');
    expect(form.get('declaration_version')).toBe('paper-declaration-v1');
    // 不手寫 Content-Type，讓瀏覽器帶 multipart 的 boundary
    expect(init.headers).toBeUndefined();
  });

  it('聲明版本過期：顯示固定句', async () => {
    vi.stubGlobal('fetch', respond(409, { error: '原文', code: 'declaration_stale' }));
    const file = new File(['%PDF-'], 'scan.pdf');
    const result = await uploadPaperScan('C1', { file, signedOn: '2026-11-29', declarationVersion: 'old' });
    expect(result).toMatchObject({ ok: false, code: 'declaration_stale', message: PAPER_HOST_ERRORS.declaration_stale });
  });
});

describe('重發與作廢', () => {
  it('重發：POST 席位的 link，回新連結', async () => {
    const fetchMock = respond(201, { data: { code: 'c', path: '/confirm/c' } });
    vi.stubGlobal('fetch', fetchMock);
    const result = await reissueSeatLink('C1', 'S1');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/contracts/C1/paper-signing/seats/S1/link');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(result.ok).toBe(true);
  });

  it('作廢：POST 確認紀錄的 revoke', async () => {
    const fetchMock = respond(200, { data: { confirmation_id: 'K1', signer_id: 'S1' } });
    vi.stubGlobal('fetch', fetchMock);
    await revokeConfirmationLink('C1', 'K1');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/contracts/C1/paper-signing/confirmations/K1/revoke');
  });

  it('席位已確認：重發回 seat_already_answered 的固定句', async () => {
    vi.stubGlobal('fetch', respond(409, { error: '原文', code: 'seat_already_answered' }));
    const result = await reissueSeatLink('C1', 'S1');
    expect(result).toMatchObject({ ok: false, message: PAPER_HOST_ERRORS.seat_already_answered });
  });
});
