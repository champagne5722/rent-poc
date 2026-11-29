import { describe, expect, it } from 'vitest';
import { parseExternalNoticeRequest } from './external-record-request';
import { NOTICE_METHODS } from './external-record-types';

// 記錄系統外的書面通知的請求檢查（MIL-259）。
describe('parseExternalNoticeRequest', () => {
  const ok = { notifiedOn: '2026-12-01', method: 'registered_mail' };

  it('必填欄位齊全：備註沒填是 null', () => {
    expect(parseExternalNoticeRequest(ok)).toEqual({ ok: true, value: { notifiedOn: '2026-12-01', method: 'registered_mail', note: null } });
  });

  it.each(NOTICE_METHODS)('四種通知方式都收：%s', (method) => {
    expect(parseExternalNoticeRequest({ ...ok, method })).toMatchObject({ ok: true });
  });

  it('備註去掉前後空白，剛好 200 字可以，201 字不行，全空白視為沒填', () => {
    expect(parseExternalNoticeRequest({ ...ok, note: `  ${'字'.repeat(200)}  ` })).toMatchObject({ ok: true, value: { note: '字'.repeat(200) } });
    expect(parseExternalNoticeRequest({ ...ok, note: '字'.repeat(201) })).toMatchObject({ ok: false });
    expect(parseExternalNoticeRequest({ ...ok, note: '   ' })).toMatchObject({ ok: true, value: { note: null } });
  });

  it.each([
    ['不是物件', 'x'],
    ['陣列', []],
    ['沒有日期', { method: 'other' }],
    ['日期格式錯誤', { ...ok, notifiedOn: '2026/12/01' }],
    ['日期不存在', { ...ok, notifiedOn: '2026-02-30' }],
    ['沒有通知方式', { notifiedOn: '2026-12-01' }],
    ['通知方式不在清單', { ...ok, method: 'email' }],
    ['備註不是文字', { ...ok, note: 5 }],
  ])('拒絕：%s', (_name, raw) => {
    expect(parseExternalNoticeRequest(raw)).toMatchObject({ ok: false });
  });
});
