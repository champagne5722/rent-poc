import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquiredAtError,
  buildTranscriptBody,
  claimedOwnerError,
  interpretConsentResponse,
  interpretTranscriptResponse,
  CONSENT_NETWORK_TEXT,
  postConsent,
  sendConsent,
  postTranscript,
  transcriptFileError,
  trustFieldError,
} from './transcript-client';
import { TRUST_FIELD_LABELS, TRUST_FIELD_MAX } from './forms';
import { trustCountText } from './transcript-texts';
import { AWAITING_REVIEW_MESSAGE } from './messages';

afterEach(() => vi.unstubAllGlobals());

describe('謄本檔案的檢查（提示與上限取自規則層）', () => {
  it('沒選檔案、副檔名不對、超過上限各有一句話；合格的回 null', () => {
    expect(transcriptFileError(null)).toBe('請選擇謄本檔案');
    expect(transcriptFileError({ name: 'a.docx', size: 10 })).toBe('謄本必須是 PDF、PNG 或 JPG。請換一個檔案');
    expect(transcriptFileError({ name: 'a.PDF', size: 21 * 1024 * 1024 })).toMatch(/^檔案不得超過 \d+ MB。請換一個較小的檔案$/);
    expect(transcriptFileError({ name: 'a.PDF', size: 1024 })).toBeNull();
    expect(transcriptFileError({ name: 'a.jpeg', size: 1024 })).toBeNull();
    expect(transcriptFileError({ name: 'noext', size: 1 })).toBe('謄本必須是 PDF、PNG 或 JPG。請換一個檔案');
  });
});

describe('文字欄位的檢查', () => {
  it('所有權人：空白、超過 100 字', () => {
    expect(claimedOwnerError('  ')).toBe('請填你主張的所有權人');
    expect(claimedOwnerError('王'.repeat(101))).toBe('所有權人不得超過 100 字');
    expect(claimedOwnerError('王小明')).toBeNull();
  });
  it('取得時間：空白、晚於今天', () => {
    expect(acquiredAtError('', '2026-12-26')).toBe('請填謄本的取得時間');
    expect(acquiredAtError('2026-12-27', '2026-12-26')).toBe('謄本的取得時間不得晚於現在');
    expect(acquiredAtError('2026-12-26', '2026-12-26')).toBeNull();
  });
  it('信託四項：空白、超過 500 字', () => {
    expect(trustFieldError('registeredOwner', ' ')).toBe('請填登記所有權人');
    expect(trustFieldError('leaseClause', 'x'.repeat(501))).toBe('出租權限條款不得超過 500 字');
    expect(trustFieldError('leaseClause', 'ok')).toBeNull();
  });
});

describe('送件的本文', () => {
  const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
  it('沒有信託：只有五個欄位', () => {
    const body = buildTranscriptBody({ file, claimedOwner: '王小明', acquiredAt: '2026-12-01', hasTrust: false, trust: {} });
    expect([...body.keys()].sort()).toEqual(['acquired_at', 'claimed_owner', 'file', 'has_trust']);
    expect(body.get('has_trust')).toBe('false');
    expect(body.get('acquired_at')).toBe('2026-12-01');
  });
  it('有信託：四項用 trust_ 開頭的欄位名', () => {
    const body = buildTranscriptBody({ file, claimedOwner: '王', acquiredAt: '2026-12-01', hasTrust: true, trust: { registeredOwner: 'a', relatedParties: 'b', registrationStatus: 'c', leaseClause: 'd' } });
    expect(body.get('has_trust')).toBe('true');
    expect(body.get('trust_registered_owner')).toBe('a');
    expect(body.get('trust_related_parties')).toBe('b');
    expect(body.get('trust_registration_status')).toBe('c');
    expect(body.get('trust_lease_clause')).toBe('d');
  });
});

describe('送件結果的判讀', () => {
  it('成功：用伺服端的訊息，沒有就用預設', () => {
    expect(interpretTranscriptResponse(200, { data: { message: '已收到' } })).toEqual({ kind: 'ok', message: '已收到' });
    expect(interpretTranscriptResponse(201, {})).toEqual({ kind: 'ok', message: AWAITING_REVIEW_MESSAGE });
  });
  it('信託缺項：每個缺的欄位各一句', () => {
    expect(interpretTranscriptResponse(422, { code: 'trust_incomplete', missing: ['leaseClause'] })).toEqual({ kind: 'field_errors', errors: { trustLeaseClause: '請填出租權限條款' } });
  });
  it('指到欄位的錯誤', () => {
    expect(interpretTranscriptResponse(422, { field: 'claimedOwner', error: '太長' })).toEqual({ kind: 'field_errors', errors: { claimedOwner: '太長' } });
    expect(interpretTranscriptResponse(422, { field: 'file' })).toEqual({ kind: 'field_errors', errors: { file: '欄位有誤，請修正後再送出' } });
  });
  it('狀態已經變了（409 或 consent_required）：要重讀畫面', () => {
    expect(interpretTranscriptResponse(409, { error: '已送出' })).toEqual({ kind: 'changed', message: '已送出。畫面已更新為最新狀態。' });
    expect(interpretTranscriptResponse(403, { code: 'consent_required' })).toEqual({ kind: 'changed', message: '目前不能送出謄本。畫面已更新為最新狀態。' });
  });
  it('其他失敗', () => {
    expect(interpretTranscriptResponse(500, {})).toEqual({ kind: 'failed', message: '送出失敗。請檢查欄位後再送出一次。' });
  });
});

describe('同意告知結果的判讀', () => {
  it('成功帶回新的狀態；版本過期要重讀；其他失敗用訊息', () => {
    const data = { property_id: 'p' };
    expect(interpretConsentResponse(200, { data })).toEqual({ kind: 'ok', ownership: data });
    expect(interpretConsentResponse(409, { code: 'notice_stale' })).toEqual({ kind: 'stale' });
    expect(interpretConsentResponse(500, { error: '壞了' })).toEqual({ kind: 'failed', message: '壞了。請稍後再按一次。' });
    expect(interpretConsentResponse(500, {})).toEqual({ kind: 'failed', message: '記錄失敗。請稍後再按一次。' });
  });
});

describe('呼叫 API', () => {
  it('送件打 POST /api/properties/<id>/ownership，網路失敗回固定訊息', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 200, ok: true, json: async () => ({ data: { message: 'm' } }) });
    vi.stubGlobal('fetch', fetchMock);
    const body = new FormData();
    expect(await postTranscript('p/1', body)).toEqual({ kind: 'ok', message: 'm' });
    expect(fetchMock).toHaveBeenCalledWith('/api/properties/p%2F1/ownership', { method: 'POST', body });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await postTranscript('p', body)).toEqual({ kind: 'failed', message: '網路發生問題。請檢查連線後再送出一次。' });
  });
  it('同意打 POST …/ownership/consent，本文是 decision 與 version', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 200, ok: true, json: async () => ({ data: { property_id: 'p' } }) });
    vi.stubGlobal('fetch', fetchMock);
    await postConsent('p', 'agree', 3);
    expect(fetchMock).toHaveBeenCalledWith('/api/properties/p/ownership/consent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'agree', version: 3 }) });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await postConsent('p', 'object', 3)).toEqual({ kind: 'failed', message: '網路發生問題。請檢查連線後再按一次。' });
  });
});

describe('告知過期之後的重讀（sendConsent）', () => {
  const ownership = { property_id: 'p' };
  /** 第一次呼叫（POST 同意）回 409 版本過期，第二次呼叫（GET 重讀）依 second 決定。 */
  const staleThen = (second: () => Promise<unknown>) =>
    vi.fn().mockResolvedValueOnce({ status: 409, ok: false, json: async () => ({ code: 'notice_stale' }) }).mockImplementationOnce(second);

  it('沒有告知版本不送', async () => {
    const none = vi.fn();
    vi.stubGlobal('fetch', none);
    expect(await sendConsent('p', 'agree', undefined)).toBeNull();
    expect(none).not.toHaveBeenCalled();
  });

  it('成功與失敗照 postConsent 的結果', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200, ok: true, json: async () => ({ data: ownership }) }));
    expect(await sendConsent('p', 'agree', 3)).toEqual({ kind: 'ok', ownership });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 500, ok: false, json: async () => ({ error: '壞了' }) }));
    expect(await sendConsent('p', 'agree', 3)).toEqual({ kind: 'failed', message: '壞了。請稍後再按一次。' });
  });

  it('版本過期：重讀成功帶回新的狀態；重讀回非 2xx 就沒有新狀態，也沒有錯誤訊息', async () => {
    vi.stubGlobal('fetch', staleThen(async () => ({ status: 200, ok: true, json: async () => ({ data: ownership }) })));
    expect(await sendConsent('p', 'agree', 3)).toEqual({ kind: 'stale', ownership, error: null });
    vi.stubGlobal('fetch', staleThen(async () => ({ status: 500, ok: false, json: async () => ({}) })));
    expect(await sendConsent('p', 'agree', 3)).toEqual({ kind: 'stale', ownership: null, error: null });
  });

  it('版本過期之後重讀斷線：和舊的物件頁區塊相同，顯示斷線的固定文字', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', staleThen(() => Promise.reject(new Error('offline'))));
    expect(await sendConsent('p', 'agree', 3)).toEqual({ kind: 'stale', ownership: null, error: CONSENT_NETWORK_TEXT });
    expect(CONSENT_NETWORK_TEXT).toBe('網路發生問題。請檢查連線後再按一次。');
  });
});

describe('輸入字數的上限提示', () => {
  it('信託欄位超過上限時，說明字數不得超過上限，文字與上限取自規則層', () => {
    const over = 'x'.repeat(TRUST_FIELD_MAX + 1);
    expect(trustFieldError('registeredOwner', over)).toBe(`${TRUST_FIELD_LABELS.registeredOwner}不得超過 ${TRUST_FIELD_MAX} 字`);
    expect(trustFieldError('leaseClause', 'x'.repeat(TRUST_FIELD_MAX))).toBeNull();
    // 出租權限條款另外顯示字數計數，和舊的物件頁區塊相同
    expect(trustCountText(12, TRUST_FIELD_MAX)).toBe(`12 / ${TRUST_FIELD_MAX}`);
  });
});
