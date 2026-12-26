import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTICE_STALE_TEXT } from '../labels/consent-notice-labels';
import {
  claimLink,
  confirmDraft,
  draftRows,
  endRequest,
  submitRequest,
  TRANSCRIPT_OUTCOME_TEXT,
  withdrawRequest,
} from './owner-flow-client';
import type { MandateRequestDraft, OwnerMandateRequest } from '../types';

const reply = (status: number, json: unknown) => vi.fn().mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => json });
const request = { id: 'r1', status: 'pending_practice' } as unknown as OwnerMandateRequest;

afterEach(() => vi.unstubAllGlobals());

describe('綁定連結（claimLink）', () => {
  it('成功帶回申請；404 是無效連結；401 要重新登入；其他用伺服端訊息；網路失敗用固定訊息', async () => {
    const fetchMock = reply(200, { data: { request } });
    vi.stubGlobal('fetch', fetchMock);
    expect(await claimLink('abc', null)).toEqual({ phase: 'done', request });
    expect(fetchMock).toHaveBeenCalledWith('/api/mandate-requests/link/abc/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await claimLink('abc', '王先生');
    expect(fetchMock).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ body: JSON.stringify({ owner_name: '王先生' }) }));
    vi.stubGlobal('fetch', reply(404, {}));
    expect(await claimLink('abc', null)).toEqual({ phase: 'invalid' });
    vi.stubGlobal('fetch', reply(401, {}));
    expect(await claimLink('abc', null)).toEqual({ phase: 'error', message: '登入已失效，請重新登入', code: 'unauthenticated' });
    vi.stubGlobal('fetch', reply(409, { error: '請先選身分', code: 'identity_not_chosen' }));
    expect(await claimLink('abc', null)).toEqual({ phase: 'error', message: '請先選身分', code: 'identity_not_chosen' });
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await claimLink('abc', null)).toEqual({ phase: 'error', message: '綁定失敗，請稍後再試', code: undefined });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await claimLink('abc', null)).toEqual({ phase: 'error', message: '網路發生問題，請檢查連線後再試' });
  });
});

describe('確認代填資料', () => {
  it('沒有告知版本不送；成功帶回單位與謄本去向；告知過期；失敗', async () => {
    const none = vi.fn();
    vi.stubGlobal('fetch', none);
    expect(await confirmDraft('r1', 'agree', undefined)).toBeNull();
    expect(none).not.toHaveBeenCalled();
    const ok = reply(200, { data: { rental_unit_id: 'u1', existing: true, transcript: 'forwarded' } });
    vi.stubGlobal('fetch', ok);
    expect(await confirmDraft('r1', 'agree', 2)).toEqual({ kind: 'ok', unitId: 'u1', existing: true, transcript: 'forwarded' });
    expect(ok).toHaveBeenCalledWith('/api/mandate-requests/r1/confirm-draft', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ consent: 'agree', version: 2 }) });
    vi.stubGlobal('fetch', reply(200, { data: {} }));
    expect(await confirmDraft('r1', 'decline', 2)).toEqual({ kind: 'ok', unitId: undefined, existing: false, transcript: 'none' });
    vi.stubGlobal('fetch', reply(409, { code: 'notice_stale' }));
    expect(await confirmDraft('r1', 'agree', 2)).toEqual({ kind: 'stale', message: NOTICE_STALE_TEXT });
    vi.stubGlobal('fetch', reply(500, { error: '壞了' }));
    expect(await confirmDraft('r1', 'agree', 2)).toEqual({ kind: 'failed', message: '壞了。請稍後再按一次。' });
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await confirmDraft('r1', 'agree', 2)).toEqual({ kind: 'failed', message: '確認失敗。請稍後再按一次。' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await confirmDraft('r1', 'agree', 2)).toEqual({ kind: 'failed', message: '網路發生問題。請檢查連線後再按一次。' });
  });
  it('謄本去向的文字：none 沒有字', () => {
    expect(TRANSCRIPT_OUTCOME_TEXT.none).toBeNull();
    expect(TRANSCRIPT_OUTCOME_TEXT.forwarded).toContain('業者代傳的謄本已轉成你的謄本');
  });
});

describe('送出申請', () => {
  it('成功；告知還沒同意；物件還沒成立；其他失敗；網路失敗', async () => {
    const ok = reply(200, { data: request });
    vi.stubGlobal('fetch', ok);
    expect(await submitRequest('r1', ['u1'])).toEqual({ kind: 'ok', request });
    expect(ok).toHaveBeenCalledWith('/api/mandate-requests/r1/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unit_ids: ['u1'] }) });
    vi.stubGlobal('fetch', reply(409, { code: 'principal_notice_required', error: '請先同意告知' }));
    expect(await submitRequest('r1', ['u1'])).toEqual({ kind: 'notice_required', message: '請先同意告知。' });
    vi.stubGlobal('fetch', reply(409, { code: 'principal_notice_required' }));
    expect(await submitRequest('r1', ['u1'])).toEqual({ kind: 'notice_required', message: '送出失敗。' });
    vi.stubGlobal('fetch', reply(409, { code: 'property_not_established' }));
    expect(await submitRequest('r1', ['u1'])).toEqual({ kind: 'not_established', message: '物件尚未成立，請等平台核對完成再送出。' });
    vi.stubGlobal('fetch', reply(400, { error: '請至少選一個租賃單位' }));
    expect(await submitRequest('r1', [])).toEqual({ kind: 'failed', message: '請至少選一個租賃單位。' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await submitRequest('r1', ['u1'])).toEqual({ kind: 'failed', message: '網路發生問題。請檢查連線後再按一次。' });
  });
});

describe('收回與結束', () => {
  it('收回：成功帶回申請；失敗用伺服端訊息', async () => {
    vi.stubGlobal('fetch', reply(200, { data: request }));
    expect(await withdrawRequest('r1')).toEqual({ kind: 'ok', request });
    vi.stubGlobal('fetch', reply(409, { error: '不能收回' }));
    expect(await withdrawRequest('r1')).toEqual({ kind: 'failed', message: '不能收回。' });
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await withdrawRequest('r1')).toEqual({ kind: 'failed', message: '收回失敗。' });
  });
  it('結束：狀態已改變時要求重讀申請', async () => {
    vi.stubGlobal('fetch', reply(200, { data: request }));
    expect(await endRequest('r1')).toEqual({ kind: 'ok', request });
    vi.stubGlobal('fetch', reply(409, { code: 'not_pending', error: '別的文字' }));
    expect(await endRequest('r1')).toEqual({ kind: 'failed', message: '申請的狀態已改變', reload: true });
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await endRequest('r1')).toEqual({ kind: 'failed', message: '結束失敗', reload: false });
  });
});

describe('代填資料的列', () => {
  it('必有名稱與地址；有值才列建號、型態、坪數、租金、備註', () => {
    const draft = { name: '甲', address: '乙路', type: null, size: null, default_rent: null, note: null } as unknown as MandateRequestDraft;
    expect(draftRows(draft).map((r) => r.label)).toEqual(['物件名稱', '地址']);
    const full = { ...draft, type: '整層', size: 20, default_rent: 25000, note: '備' } as unknown as MandateRequestDraft;
    expect(draftRows(full).map((r) => `${r.label}:${r.value}`)).toEqual(['物件名稱:甲', '地址:乙路', '型態:整層', '坪數:20 坪', '預設租金:25,000 元/月', '備註:備']);
  });
});
