import { describe, expect, it } from 'vitest';
import { propertyGroup, registration } from '@/components/registration/registration-fixtures';
import { buildPropertyPayload, propertyEditorMode, SAVE_FAILED_MESSAGE, saveErrorMessage } from './editor-form';

// 物件登錄與編輯表單的模式與送出內容（MIL-222 畫面段）。

const NEW_VALUES = {
  name: '大安區溫馨兩房',
  address: '台北市大安區和平東路二段 100 號 3 樓',
  type: '整層住家',
  anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo: '01234', subNo: '000' } },
};

describe('propertyEditorMode', () => {
  it('登錄新物件是 new', () => {
    expect(propertyEditorMode('new')).toBe('new');
  });
  it('stage 是 registration 的申請是 registration', () => {
    expect(propertyEditorMode(registration('R1', 'awaiting_transcript'))).toBe('registration');
  });
  it('已成立物件的單位是 property', () => {
    expect(propertyEditorMode(propertyGroup('P1', 'property').units[0])).toBe('property');
  });
});

// 設備不在物件的表單裡：它是放在租賃單位裡的動產（#527）
describe('buildPropertyPayload', () => {
  it('登錄新物件：帶建號，沒有設備', () => {
    const payload = buildPropertyPayload('new', NEW_VALUES);
    expect(payload).not.toHaveProperty('equipment');
    expect(payload.anchor).toMatchObject({ key: { city: 'A', buildingNo: '01234' } });
  });

  it('編輯登錄申請與已成立的物件：只送表單的值，不帶建號', () => {
    for (const editing of [registration('R1', 'under_review'), propertyGroup('P1', 'property').units[0]]) {
      const payload = buildPropertyPayload(editing, { name: '改過的名稱' });
      expect(payload).toEqual({ name: '改過的名稱', anchor: undefined });
    }
  });
});

describe('saveErrorMessage', () => {
  it('後端擋下分租單位時顯示它的固定訊息', () => {
    const body = { error: '物件尚未成立，要等平台核對通過才能新增分租單位與照片', code: 'property_not_established' };
    expect(saveErrorMessage(body)).toBe(body.error);
  });
  it('其他錯誤沿用後端的訊息', () => {
    expect(saveErrorMessage({ error: '請輸入名稱' })).toBe('請輸入名稱');
  });
  it('後端沒給訊息時用通用文字', () => {
    expect(saveErrorMessage(null)).toBe(SAVE_FAILED_MESSAGE);
    expect(saveErrorMessage({})).toBe(SAVE_FAILED_MESSAGE);
    expect(saveErrorMessage({ error: '' })).toBe(SAVE_FAILED_MESSAGE);
  });
});
