import { describe, expect, it } from 'vitest';
import { propertyGroup, registration } from '@/components/registration/registration-fixtures';
import type { EquipmentItem } from '@/lib/types';
import { buildPropertyPayload, propertyEditorMode, SAVE_FAILED_MESSAGE, saveErrorMessage, showsEquipmentField } from './editor-form';

// 物件登錄與編輯表單的模式與送出內容（MIL-222 畫面段）。

const EQUIPMENT: EquipmentItem[] = [
  { name: '冷氣', quantity: 2 },
  { name: '洗衣機', quantity: 1 },
];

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
  it('只有 property 顯示設備欄位', () => {
    expect(showsEquipmentField('new')).toBe(false);
    expect(showsEquipmentField('registration')).toBe(false);
    expect(showsEquipmentField('property')).toBe(true);
  });
});

describe('buildPropertyPayload', () => {
  it('登錄新物件：設備是空陣列，帶建號', () => {
    const payload = buildPropertyPayload('new', { ...NEW_VALUES, equipment: EQUIPMENT });
    expect(payload.equipment).toEqual([]);
    expect(payload.anchor).toMatchObject({ key: { city: 'A', buildingNo: '01234' } });
  });

  it('登錄新物件：表單沒有設備欄位時也送空陣列', () => {
    expect(buildPropertyPayload('new', NEW_VALUES).equipment).toEqual([]);
  });

  it('編輯登錄申請：現有的設備原樣送回，不帶建號', () => {
    const editing = registration('R1', 'under_review', { equipment: EQUIPMENT });
    const payload = buildPropertyPayload(editing, { name: '改過的名稱' });
    expect(payload.equipment).toEqual(EQUIPMENT);
    expect(payload.name).toBe('改過的名稱');
    expect(payload.anchor).toBeUndefined();
  });

  it('編輯登錄申請：現有設備是空的就送空陣列', () => {
    expect(buildPropertyPayload(registration('R1', 'under_review'), { name: 'x' }).equipment).toEqual([]);
  });

  it('編輯已成立物件：送表單的設備，不帶建號', () => {
    const unit = propertyGroup('P1', 'property').units[0];
    const payload = buildPropertyPayload(unit, { name: 'x', equipment: EQUIPMENT });
    expect(payload.equipment).toEqual(EQUIPMENT);
    expect(payload.anchor).toBeUndefined();
  });
});

describe('saveErrorMessage', () => {
  it('後端擋下設備時顯示它的固定訊息', () => {
    const body = { error: '物件尚未成立，要等平台核對通過才能新增分租單位、設備與照片', code: 'property_not_established' };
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
