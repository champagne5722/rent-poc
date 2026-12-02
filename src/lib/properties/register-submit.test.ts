import { describe, expect, it, vi } from 'vitest';
import { REGISTRATION_EXISTING_MESSAGE, REGISTRATION_SUBMITTED_MESSAGE } from './registration-display';
import { SAVE_FAILED_MESSAGE } from './editor-form';
import { submitRegistration } from './register-submit';

// 登錄物件送出的五種結果（#273），用假的 fetch。

const PAYLOAD = { name: '大安區溫馨兩房' };

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('submitRegistration', () => {
  it('新的申請：導到申請的詳情頁，訊息是已送出登錄申請', async () => {
    const doFetch = respond(201, { data: { id: 'R1' } });
    const result = await submitRegistration(PAYLOAD, doFetch);
    expect(result).toEqual({ kind: 'submitted', message: REGISTRATION_SUBMITTED_MESSAGE, href: '/registrations/R1' });
    expect(doFetch).toHaveBeenCalledWith('/api/properties', expect.objectContaining({ method: 'POST', body: JSON.stringify(PAYLOAD) }));
  });

  it('同一個建號已登錄過：導到既有的那一筆', async () => {
    const result = await submitRegistration(PAYLOAD, respond(200, { data: { id: 'P1', existing: true } }));
    expect(result).toEqual({ kind: 'existing', message: REGISTRATION_EXISTING_MESSAGE, href: '/properties/P1' });
  });

  it('回應成功但沒有 id：通用的儲存失敗訊息，不換頁', async () => {
    const result = await submitRegistration(PAYLOAD, respond(200, { data: {} }));
    expect(result).toEqual({ kind: 'no_id', message: SAVE_FAILED_MESSAGE });
  });

  it('伺服器回錯誤：顯示後端的訊息；沒有訊息時用通用文字', async () => {
    expect(await submitRegistration(PAYLOAD, respond(400, { error: '建號格式錯誤' }))).toEqual({ kind: 'server_error', message: '建號格式錯誤' });
    expect(await submitRegistration(PAYLOAD, respond(500, 'not json'))).toEqual({ kind: 'server_error', message: SAVE_FAILED_MESSAGE });
  });

  it('網路錯誤：fetch 拋錯時回通用文字', async () => {
    const doFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect(await submitRegistration(PAYLOAD, doFetch)).toEqual({ kind: 'network_error', message: SAVE_FAILED_MESSAGE });
  });
});
