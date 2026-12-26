import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTICE_STALE_TEXT } from '../labels/consent-notice-labels';
import type { OwnerMandateRequest } from '../types';
import { confirmDraftFlow, endFlow, submitFlow, withdrawFlow, type FlowEffects } from './owner-flow-actions';
import { NETWORK_RETRY_TEXT } from './owner-flow-client';

// 屋主處理申請：動作之後的重新讀取斷線時，提示要和舊的後台元件（OwnerRequestFlow）相同（#1538 審查修正）。
// 舊版的 try/catch 包住整段：動作本身與動作後的重讀。重讀丟出例外時，一律顯示「網路發生問題。請檢查連線後再按一次。」。

const reply = (status: number, json: unknown) => vi.fn().mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => json });
const request = { id: 'r1', status: 'pending_practice' } as unknown as OwnerMandateRequest;
const offline = () => Promise.reject(new Error('offline'));
const effects = (overrides: Partial<FlowEffects> = {}): FlowEffects => ({ refreshRequest: vi.fn().mockResolvedValue(undefined), reloadAll: vi.fn().mockResolvedValue(undefined), ...overrides });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('確認代填資料之後', () => {
  it('成功：帶回單位與謄本去向，並重讀申請與選單', async () => {
    vi.stubGlobal('fetch', reply(200, { data: { rental_unit_id: 'u1', existing: true, transcript: 'forwarded' } }));
    const fx = effects();
    expect(await confirmDraftFlow('r1', 'agree', 2, fx)).toEqual({ kind: 'ok', unitId: 'u1', existing: true, transcript: 'forwarded', error: null });
    expect(fx.reloadAll).toHaveBeenCalledTimes(1);
  });

  it('成功之後重讀斷線：單位與謄本去向照留，提示是斷線的固定文字', async () => {
    vi.stubGlobal('fetch', reply(200, { data: { rental_unit_id: 'u1' } }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await confirmDraftFlow('r1', 'agree', 2, effects({ reloadAll: offline }))).toEqual({ kind: 'ok', unitId: 'u1', existing: false, transcript: 'none', error: NETWORK_RETRY_TEXT });
  });

  it('告知已過期：重讀申請，再顯示固定文字；重讀斷線時顯示斷線的固定文字', async () => {
    vi.stubGlobal('fetch', reply(409, { code: 'notice_stale' }));
    const fx = effects();
    expect(await confirmDraftFlow('r1', 'agree', 2, fx)).toEqual({ kind: 'error', message: NOTICE_STALE_TEXT });
    expect(fx.refreshRequest).toHaveBeenCalledTimes(1);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await confirmDraftFlow('r1', 'agree', 2, effects({ refreshRequest: offline }))).toEqual({ kind: 'error', message: NETWORK_RETRY_TEXT });
  });

  it('沒有告知版本不送；伺服端失敗與斷線各有固定文字', async () => {
    const none = vi.fn();
    vi.stubGlobal('fetch', none);
    expect(await confirmDraftFlow('r1', 'agree', undefined, effects())).toEqual({ kind: 'skipped' });
    expect(none).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', reply(500, { error: '壞了' }));
    expect(await confirmDraftFlow('r1', 'agree', 2, effects())).toEqual({ kind: 'error', message: '壞了。請稍後再按一次。' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await confirmDraftFlow('r1', 'agree', 2, effects())).toEqual({ kind: 'error', message: NETWORK_RETRY_TEXT });
  });
});

describe('送出之後', () => {
  it('成功帶回申請；別的視窗改過告知：要重讀告知；失敗用伺服端文字', async () => {
    vi.stubGlobal('fetch', reply(200, { data: request }));
    expect(await submitFlow('r1', ['u1'], effects())).toEqual({ kind: 'ok', request });
    vi.stubGlobal('fetch', reply(409, { code: 'principal_notice_required', error: '請先同意告知' }));
    expect(await submitFlow('r1', ['u1'], effects())).toEqual({ kind: 'error', message: '請先同意告知。', reloadNotice: true, clearPicked: false });
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await submitFlow('r1', ['u1'], effects())).toEqual({ kind: 'error', message: '送出失敗。', reloadNotice: false, clearPicked: false });
  });

  it('物件還沒成立：清掉已選的單位並重讀；重讀斷線時顯示斷線的固定文字', async () => {
    vi.stubGlobal('fetch', reply(409, { code: 'property_not_established', error: '物件還沒成立' }));
    const fx = effects();
    expect(await submitFlow('r1', ['u1'], fx)).toEqual({ kind: 'error', message: '物件還沒成立。', reloadNotice: false, clearPicked: true });
    expect(fx.reloadAll).toHaveBeenCalledTimes(1);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await submitFlow('r1', ['u1'], effects({ reloadAll: offline }))).toEqual({ kind: 'error', message: NETWORK_RETRY_TEXT, reloadNotice: false, clearPicked: true });
  });

  it('斷線：固定文字', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await submitFlow('r1', ['u1'], effects())).toEqual({ kind: 'error', message: NETWORK_RETRY_TEXT, reloadNotice: false, clearPicked: false });
  });
});

describe('收回與結束之後', () => {
  it('收回：成功帶回申請；失敗用伺服端文字；斷線用固定文字', async () => {
    vi.stubGlobal('fetch', reply(200, { data: request }));
    expect(await withdrawFlow('r1')).toEqual({ kind: 'ok', request });
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await withdrawFlow('r1')).toEqual({ kind: 'error', message: '收回失敗。' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await withdrawFlow('r1')).toEqual({ kind: 'error', message: NETWORK_RETRY_TEXT });
  });

  it('結束：成功帶回申請；失敗要重讀時重讀；重讀斷線時，失敗的原因與斷線兩句都顯示', async () => {
    vi.stubGlobal('fetch', reply(200, { data: request }));
    expect(await endFlow('r1', effects())).toEqual({ kind: 'ok', request });
    vi.stubGlobal('fetch', reply(409, { code: 'not_pending', error: '狀態已改變' }));
    const fx = effects();
    const failed = await endFlow('r1', fx);
    expect(failed.kind).toBe('error');
    expect(fx.refreshRequest).toHaveBeenCalledTimes(1);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    if (failed.kind !== 'error') throw new Error('要是失敗');
    expect(failed.message).not.toBe('');
    // 失敗的原因與斷線兩句都要看得到
    expect(await endFlow('r1', effects({ refreshRequest: offline }))).toEqual({ kind: 'error', message: `${failed.message.replace(/。$/, '')}。${NETWORK_RETRY_TEXT}` });
    // 伺服端的原因沒有句號時補上，兩句不黏在一起
    vi.stubGlobal('fetch', reply(404, { code: 'not_found', error: '找不到這份申請' }));
    expect(await endFlow('r1', effects({ refreshRequest: offline }))).toEqual({ kind: 'error', message: `找不到這份申請。${NETWORK_RETRY_TEXT}` });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    expect(await endFlow('r1', effects())).toEqual({ kind: 'error', message: NETWORK_RETRY_TEXT });
  });
});
