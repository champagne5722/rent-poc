// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  emptyNoticeRecordForm,
  firstNoticeRecordError,
  hasNoticeRecordErrors,
  noticeRecordAriaProps,
  todayInTaipei,
  toNoticeRecordFormData,
  validateNoticeEvidence,
  validateNoticeRecord,
} from './notice-record-form';

// 記錄書面通知表單的檢查（MIL-259 畫面段）。

const TODAY = '2026-12-05';
const valid = () => ({ ...emptyNoticeRecordForm(TODAY), method: 'registered_mail' as const });

describe('validateNoticeRecord', () => {
  it('預設值：日期是今天，通知方式還沒選，只缺通知方式', () => {
    const form = emptyNoticeRecordForm(TODAY);
    expect(form).toEqual({ notifiedOn: TODAY, method: null, note: '', evidence: null });
    expect(validateNoticeRecord(form, TODAY)).toEqual({ method: '請選擇通知方式。' });
  });

  it('必填齊全：沒有錯誤。備註與憑證選填', () => {
    expect(hasNoticeRecordErrors(validateNoticeRecord(valid(), TODAY))).toBe(false);
  });

  it('日期：空白、不存在、晚於今天各有錯誤。今天與過去可以', () => {
    expect(validateNoticeRecord({ ...valid(), notifiedOn: '' }, TODAY).notifiedOn).toBe('請填通知日期。');
    expect(validateNoticeRecord({ ...valid(), notifiedOn: '2026-02-30' }, TODAY).notifiedOn).toBe('請填通知日期。');
    expect(validateNoticeRecord({ ...valid(), notifiedOn: '2026-12-06' }, TODAY).notifiedOn).toBe('通知日期不能晚於今天。');
    expect(validateNoticeRecord({ ...valid(), notifiedOn: TODAY }, TODAY).notifiedOn).toBeUndefined();
    expect(validateNoticeRecord({ ...valid(), notifiedOn: '2026-11-01' }, TODAY).notifiedOn).toBeUndefined();
  });

  it('備註：200 字可以，201 字不行，只算去掉前後空白之後的字數', () => {
    expect(validateNoticeRecord({ ...valid(), note: ` ${'字'.repeat(200)} ` }, TODAY).note).toBeUndefined();
    expect(validateNoticeRecord({ ...valid(), note: '字'.repeat(201) }, TODAY).note).toBe('備註最多 200 字。');
  });

  it('憑證：只收 PDF，10 MB 以內', () => {
    expect(validateNoticeEvidence(null)).toBeUndefined();
    expect(validateNoticeEvidence({ type: 'application/pdf', size: 10 * 1024 * 1024 })).toBeUndefined();
    expect(validateNoticeEvidence({ type: 'application/pdf', size: 10 * 1024 * 1024 + 1 })).toBe('憑證不能超過 10 MB。');
    expect(validateNoticeEvidence({ type: 'image/png', size: 10 })).toBe('憑證只收 PDF。');
  });

  it('第一個錯誤欄位依畫面由上到下', () => {
    expect(firstNoticeRecordError({ method: 'x', note: 'y' })).toBe('method');
    expect(firstNoticeRecordError({ notifiedOn: 'a', method: 'x' })).toBe('notifiedOn');
    expect(firstNoticeRecordError({})).toBeNull();
  });
});

describe('toNoticeRecordFormData', () => {
  it('欄位名稱照資料段：notifiedOn、method、note、evidence。備註去掉空白，沒填就不送', () => {
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], '回執.pdf', { type: 'application/pdf' });
    const data = toNoticeRecordFormData({ notifiedOn: '2026-12-01', method: 'other', note: '  備註  ', evidence: file });
    expect(data.get('notifiedOn')).toBe('2026-12-01');
    expect(data.get('method')).toBe('other');
    expect(data.get('note')).toBe('備註');
    expect((data.get('evidence') as File).name).toBe('回執.pdf');
    const bare = toNoticeRecordFormData({ notifiedOn: '2026-12-01', method: 'other', note: '  ', evidence: null });
    expect(bare.has('note')).toBe(false);
    expect(bare.has('evidence')).toBe(false);
  });
});

describe('輔助函式', () => {
  it('無障礙屬性：有錯誤時 aria-invalid 並引用錯誤文字', () => {
    expect(noticeRecordAriaProps('f', '錯', true)).toEqual({ 'aria-invalid': true, 'aria-describedby': 'f-error f-hint' });
    expect(noticeRecordAriaProps('f', undefined, true)).toEqual({ 'aria-invalid': undefined, 'aria-describedby': 'f-hint' });
    expect(noticeRecordAriaProps('f', undefined, false)).toEqual({ 'aria-invalid': undefined, 'aria-describedby': undefined });
  });

  it('台北今天：UTC 晚上 16 點已是台北隔天', () => {
    expect(todayInTaipei(new Date('2026-12-31T15:59:00.000Z'))).toBe('2026-12-31');
    expect(todayInTaipei(new Date('2026-12-31T16:00:00.000Z'))).toBe('2027-01-01');
  });
});
