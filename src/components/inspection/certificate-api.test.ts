// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CERTIFICATE_ERROR_TEXT, CERTIFICATE_TEXT, certificateErrorText } from '@/lib/labels/certificate-labels';
import {
  certificatePreviewUrl,
  certificateSignedPdfUrl,
  checkCertificate,
  generateCertificate,
  getCertificateSignLink,
  getCertificateSigning,
  listCertificates,
  loadPractitionerOptions,
  sendCertificate,
  simulateCertificateSigning,
  voidCertificate,
} from './certificate-api';

// 點交證明的 API 呼叫與錯誤碼對照（MIL-138 畫面段）。

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000010';
const CERT_ID = '01HZ0000000000000000000020';
const BASE = `/api/cases/${CASE_ID}/inspections/${REC_ID}/certificates`;
const CHOICE = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: null };

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}
const lastCall = (fn: ReturnType<typeof mockFetch>) => fn.mock.calls[0] as unknown as [string, RequestInit | undefined];

afterEach(() => vi.unstubAllGlobals());

describe('API 呼叫', () => {
  it('列出：GET /certificates，回 data', async () => {
    const fn = mockFetch(200, { data: [] });
    expect(await listCertificates(CASE_ID, REC_ID)).toEqual({ ok: true, data: [] });
    expect(lastCall(fn)).toEqual([BASE, undefined]);
  });

  it('產出：POST /certificates', async () => {
    const fn = mockFetch(201, { data: { id: CERT_ID } });
    await generateCertificate(CASE_ID, REC_ID);
    const [url, init] = lastCall(fn);
    expect(url).toBe(BASE);
    expect(init?.method).toBe('POST');
  });

  it('送簽前檢查：沒有人選時 body 是空物件，有人選時帶 practitioner', async () => {
    const fn = mockFetch(200, { data: { ok: true } });
    await checkCertificate(CASE_ID, REC_ID, CERT_ID, null);
    await checkCertificate(CASE_ID, REC_ID, CERT_ID, CHOICE);
    const [url, init] = lastCall(fn);
    expect(url).toBe(`${BASE}/${CERT_ID}/check`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({});
    expect(JSON.parse((fn.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({ practitioner: CHOICE });
  });

  it('送簽：POST .../send，帶 practitioner', async () => {
    const fn = mockFetch(200, { data: { id: CERT_ID, mock: true, notices: [] } });
    expect(await sendCertificate(CASE_ID, REC_ID, CERT_ID, CHOICE)).toEqual({ ok: true, data: { id: CERT_ID, mock: true, notices: [] } });
    const [url, init] = lastCall(fn);
    expect(url).toBe(`${BASE}/${CERT_ID}/send`);
    expect(JSON.parse(init?.body as string)).toEqual({ practitioner: CHOICE });
  });

  it('送簽被檢查擋下（400）：回全部原因，訊息用伺服器的', async () => {
    const reasons = [
      { code: 'practitioner_not_assigned', message: '尚未指派執業人員' },
      { code: 'credential_not_signable', message: '證書已失效', seatRuleId: 'seat-1' },
    ];
    mockFetch(400, { error: '無法送簽：尚未指派執業人員。證書已失效', reasons });
    expect(await sendCertificate(CASE_ID, REC_ID, CERT_ID, null)).toEqual({
      ok: false,
      status: 400,
      code: null,
      message: '無法送簽：尚未指派執業人員。證書已失效',
      reasons,
    });
  });

  it('撤回與放棄：POST .../void', async () => {
    const fn = mockFetch(200, { data: { id: CERT_ID, state: 'lapsed' } });
    await voidCertificate(CASE_ID, REC_ID, CERT_ID);
    const [url, init] = lastCall(fn);
    expect(url).toBe(`${BASE}/${CERT_ID}/void`);
    expect(init?.method).toBe('POST');
  });

  it('專任管理人員的候選清單：GET .../practitioner-options', async () => {
    const fn = mockFetch(200, { data: { available: true, registryKind: 'seed', seats: [] } });
    const result = await loadPractitionerOptions(CASE_ID, REC_ID, CERT_ID);
    expect(result).toMatchObject({ ok: true, data: { available: true, seats: [] } });
    expect(lastCall(fn)[0]).toBe(`${BASE}/${CERT_ID}/practitioner-options`);
  });

  it('網路失敗回 status 0，不丟例外', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
    expect(await listCertificates(CASE_ID, REC_ID)).toEqual({ ok: false, status: 0, code: null, message: CERTIFICATE_TEXT.networkError, reasons: [] });
  });

  it('預覽與已簽 PDF 的網址', () => {
    expect(certificatePreviewUrl(CASE_ID, REC_ID, CERT_ID)).toBe(`${BASE}/${CERT_ID}/pdf`);
    expect(certificateSignedPdfUrl(CASE_ID, REC_ID, CERT_ID)).toBe(`${BASE}/${CERT_ID}/signed-pdf`);
  });
});

describe('簽署輔助的 API 呼叫（MIL-267）', () => {
  it('簽署進度：GET .../signing', async () => {
    const info = { mode: 'mock', currentSigner: { role: 'party_b', name: '王大同' }, pendingCount: 3 };
    const fn = mockFetch(200, { data: info });
    expect(await getCertificateSigning(CASE_ID, REC_ID, CERT_ID)).toEqual({ ok: true, data: info });
    expect(lastCall(fn)).toEqual([`${BASE}/${CERT_ID}/signing`, undefined]);
  });

  it('取得簽署連結：GET .../sign-link，回連結', async () => {
    const fn = mockFetch(200, { data: { role: 'party_b', name: '王大同', email: 'a@example.com', signLink: 'https://sign.example.com/x' } });
    const result = await getCertificateSignLink(CASE_ID, REC_ID, CERT_ID);
    expect(result).toMatchObject({ ok: true, data: { signLink: 'https://sign.example.com/x' } });
    expect(lastCall(fn)[0]).toBe(`${BASE}/${CERT_ID}/sign-link`);
  });

  it('取得簽署連結失敗：用伺服器的訊息', async () => {
    mockFetch(409, { error: '簽署服務商沒有待簽方' });
    expect(await getCertificateSignLink(CASE_ID, REC_ID, CERT_ID)).toMatchObject({ ok: false, status: 409, message: '簽署服務商沒有待簽方' });
  });

  it('模擬簽署：POST .../simulate，帶 event 與 reason', async () => {
    const fn = mockFetch(200, { data: { id: CERT_ID, status: 'signing' } });
    expect(await simulateCertificateSigning(CASE_ID, REC_ID, CERT_ID, 'declined', '內容有誤')).toEqual({ ok: true, data: { id: CERT_ID, status: 'signing' } });
    const [url, init] = lastCall(fn);
    expect(url).toBe(`${BASE}/${CERT_ID}/simulate`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ event: 'declined', reason: '內容有誤' });
  });
});

describe('錯誤碼文字', () => {
  it.each(Object.keys(CERTIFICATE_ERROR_TEXT))('%s 對照成文字，不直接顯示碼', async (code) => {
    mockFetch(409, { error: '伺服器的訊息', code });
    const result = await generateCertificate(CASE_ID, REC_ID);
    expect(result).toMatchObject({ ok: false, status: 409, code, message: CERTIFICATE_ERROR_TEXT[code] });
  });

  it('伺服器會回的碼都有對照', () => {
    for (const code of ['not_certifiable', 'not_applicable', 'already_live', 'photo_hash_missing', 'wrong_state', 'no_contract', 'no_lessee']) {
      expect(CERTIFICATE_ERROR_TEXT[code]).toBeTruthy();
    }
  });

  it('沒有碼：403 與 404 用沒有權限的文字，其他用伺服器訊息，連訊息都沒有用通用文字', () => {
    expect(certificateErrorText(null, '案件不存在', 404)).toBe(CERTIFICATE_TEXT.forbiddenError);
    expect(certificateErrorText(null, 'x', 403)).toBe(CERTIFICATE_TEXT.forbiddenError);
    expect(certificateErrorText(null, 'practitioner 必須是物件', 400)).toBe('practitioner 必須是物件');
    expect(certificateErrorText(null, '', 500)).toBe(CERTIFICATE_TEXT.genericError);
  });
});
