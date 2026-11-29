// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_DELIVERY_ERRORS } from '@/lib/labels/review-period-labels';
import { readReviewDelivery, recordReviewDelivery } from './review-delivery-api';

// 記錄交付日 API 的呼叫與錯誤文字對照（MIL-242 畫面段）。

const ID = '01HZ0000000000000000000001';
const RECORDED = { review_delivered_on: '2026-11-26', review_delivered_at: '2026-11-29T10:30:00.000Z', review_signable_on: '2026-11-30' };

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('記錄交付日', () => {
  it('POST，本文只有 delivered_on，不傳任何時間', async () => {
    const fn = mockFetch(200, { data: RECORDED });
    const result = await recordReviewDelivery(ID, '2026-11-26');
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe(`/api/contracts/${ID}/review-delivery`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ delivered_on: '2026-11-26' });
    expect(result).toEqual({ ok: true, data: RECORDED });
  });

  it('400 日期不合：固定文字，不顯示伺服器原文', async () => {
    mockFetch(400, { error: '交付日不得晚於今天', code: 'review_delivery_date_invalid' });
    const result = await recordReviewDelivery(ID, '2099-01-01');
    expect(result).toEqual({ ok: false, status: 400, code: 'review_delivery_date_invalid', message: REVIEW_DELIVERY_ERRORS.future });
  });

  it('409 非草稿：固定文字', async () => {
    mockFetch(409, { error: '僅草稿可記錄交付日；已送簽的合約請先撤回' });
    const result = await recordReviewDelivery(ID, '2026-11-26');
    expect(result).toMatchObject({ ok: false, status: 409, message: REVIEW_DELIVERY_ERRORS.notDraft });
  });

  it('網路失敗：狀態碼 0，通用文字，不丟例外', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    const result = await recordReviewDelivery(ID, '2026-11-26');
    expect(result).toEqual({ ok: false, status: 0, code: null, message: REVIEW_DELIVERY_ERRORS.failed });
  });

  it('沒有 JSON 本文的 500', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('oops', { status: 500 })));
    const result = await recordReviewDelivery(ID, '2026-11-26');
    expect(result).toMatchObject({ ok: false, status: 500, message: REVIEW_DELIVERY_ERRORS.failed });
  });
});

describe('讀目前的交付日', () => {
  it('取出 review_delivered_on 與 review_delivered_at', async () => {
    const fn = mockFetch(200, { data: { id: ID, review_delivered_on: '2026-11-26', review_delivered_at: '2026-11-29T10:30:00.000Z' } });
    expect(await readReviewDelivery(ID)).toEqual({ deliveredOn: '2026-11-26', deliveredAt: '2026-11-29T10:30:00.000Z' });
    expect(fn.mock.calls[0][0]).toBe(`/api/contracts/${ID}`);
  });

  it('被清空時是 null', async () => {
    mockFetch(200, { data: { id: ID, review_delivered_on: null, review_delivered_at: null } });
    expect(await readReviewDelivery(ID)).toEqual({ deliveredOn: null, deliveredAt: null });
  });

  it('讀不到回 null', async () => {
    mockFetch(500, {});
    expect(await readReviewDelivery(ID)).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    expect(await readReviewDelivery(ID)).toBeNull();
  });
});
