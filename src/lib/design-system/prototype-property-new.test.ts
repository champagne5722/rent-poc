import { describe, expect, it } from 'vitest';
import { fieldError, formErrors, resolve, visibleFields, type FieldDef } from '@/components/reui/templates/form-fields';
import { SAVE_FAILED_MESSAGE } from '@/lib/properties/editor-form';
import { parsePropertyCreateInput } from '@/lib/properties/input';
import { PROPERTY_TYPES } from '@/lib/types';
import { FILLED_VALUES, INITIAL_VALUES, PROPERTY_NEW_PROTOTYPE_HREF, PROPERTY_NEW_SITUATIONS, propertyFormGroups, propertyNewPrototype, propertyPayload, submitPrototypeRegistration } from './prototype-property-new';

// 登錄物件的原型（#1354）：欄位、選項、預設值、規則與訊息要和正式頁（components/PropertyNewPage.tsx、PropertyBasicFields、AnchorFields）相同。
// 期望值照正式頁的原始碼逐字寫下，不從原型的定義推算。

const groups = propertyFormGroups();
const field = (name: string) => visibleFields(groups, { 'anchor.key.city': 'A', 'anchor.key.town': '02' }).find((f) => f.name === name) as FieldDef;

describe('登錄物件原型的欄位', () => {
  it('兩組欄位與標籤和正式頁相同，沒有多也沒有少', () => {
    expect(groups.map((g) => g.title)).toEqual(['基本資料', '建號']);
    expect(groups.map((g) => g.rows.flat().map((f) => f.label))).toEqual([
      ['物件名稱', '完整地址', '型態', '坪數', '預設租金（元/月）', '備註'],
      ['縣市', '鄉鎮市區', '段小段', '建號', '分號', '緯度（選填）', '經度（選填）'],
    ]);
  });

  it('型態的選項與預設值和正式頁相同', () => {
    const type = field('type');
    expect(type.kind === 'select' && resolve(type.options, {}).map((o) => o.label)).toEqual([...PROPERTY_TYPES]);
    expect(INITIAL_VALUES).toEqual({ type: '整層住家' });
  });

  it('什麼都沒填就送出：必填欄位的訊息和正式頁相同', () => {
    expect(formErrors(groups, INITIAL_VALUES)).toEqual({
      name: '請輸入名稱',
      address: '請輸入地址',
      'anchor.key.city': '請選縣市',
      'anchor.key.town': '請選鄉鎮市區',
      'anchor.key.section': '請選段小段',
      'anchor.key.buildingNo': '請填建號',
    });
  });

  it('建號、分號的格式與座標成對的訊息和正式頁相同', () => {
    expect(fieldError(groups, 'anchor.key.buildingNo', { 'anchor.key.buildingNo': '00000' })).toBe('建號為 1 到 5 位數字，不能全是 0');
    expect(fieldError(groups, 'anchor.key.buildingNo', { 'anchor.key.buildingNo': '123456' })).toBe('建號為 1 到 5 位數字，不能全是 0');
    expect(fieldError(groups, 'anchor.key.subNo', { 'anchor.key.subNo': '1234' })).toBe('分號為 1 到 3 位數字');
    expect(fieldError(groups, 'anchor.longitude', { 'anchor.latitude': '25.03' })).toBe('座標請同時填緯度與經度');
    expect(fieldError(groups, 'anchor.latitude', { 'anchor.longitude': '121.5' })).toBe('座標請同時填緯度與經度');
  });

  it('鄉鎮市區要先選縣市，段小段要先選鄉鎮市區；提示和正式頁相同', () => {
    const town = groups[1].rows.flat().find((f) => f.name === 'anchor.key.town')!;
    const section = groups[1].rows.flat().find((f) => f.name === 'anchor.key.section')!;
    expect(resolve(town.disabled, {})).toBe(true);
    expect(resolve(town.placeholder, {})).toBe('先選縣市');
    expect(resolve(town.placeholder, { 'anchor.key.city': 'A' })).toBe('選鄉鎮市區');
    expect(resolve(section.disabled, { 'anchor.key.city': 'A' })).toBe(true);
    expect(resolve(section.placeholder, { 'anchor.key.city': 'A' })).toBe('先選鄉鎮市區');
    expect(resolve(section.placeholder, { 'anchor.key.city': 'A', 'anchor.key.town': '02' })).toBe('輸入段名搜尋');
    const city = groups[1].rows.flat().find((f) => f.name === 'anchor.key.city')!;
    expect(city.kind === 'select' && city.clears).toEqual(['anchor.key.town']);
    expect(town.kind === 'select' && town.clears).toEqual(['anchor.key.section']);
  });

  it('段小段的選項寫段名與段碼；跨越多個鄉鎮市區的段有正式頁的那一句提示', () => {
    const section = groups[1].rows.flat().find((f) => f.name === 'anchor.key.section')!;
    const yonghe = { 'anchor.key.city': 'F', 'anchor.key.town': '33' };
    expect(section.kind === 'select' && resolve(section.options, yonghe).map((o) => o.label)).toContain('潭墘 潭墘（1818）');
    expect(resolve(section.description, { ...yonghe, 'anchor.key.section': '1818' })).toBe('此段跨越多個鄉鎮市區，建號登記在主行政區，系統會自動處理。');
    expect(resolve(section.description, { ...yonghe, 'anchor.key.section': '1819' })).toBeUndefined();
  });

  it('建號與分號的提示和正式頁相同', () => {
    expect(resolve(field('anchor.key.buildingNo').description, {})).toBe('不足 5 碼時系統補零');
    expect(resolve(field('anchor.key.subNo').description, {})).toBe('沒有分號請留空');
  });
});

describe('登錄物件原型的送出', () => {
  it('填好的假資料，正式的伺服端規則也收（縣市、鄉鎮市區與段碼是真的）', () => {
    expect(formErrors(groups, FILLED_VALUES)).toEqual({});
    const parsed = parsePropertyCreateInput(JSON.parse(JSON.stringify(propertyPayload(FILLED_VALUES))));
    expect(parsed.ok, parsed.ok ? '' : parsed.error).toBe(true);
  });

  it('送出成功到登錄申請頁（原型的暫用頁）；失敗時的原因和正式頁相同', async () => {
    const done = await submitPrototypeRegistration(FILLED_VALUES, 'ok');
    expect(done).toMatchObject({ kind: 'done' });
    expect(done.kind === 'done' && done.href.startsWith(`${PROPERTY_NEW_PROTOTYPE_HREF.replace('/properties/new', '')}/registrations/`)).toBe(true);
    // 假的伺服端回 500、沒有 error 文字：正式頁（register-submit.ts 的 server_error）顯示通用的「儲存失敗」
    expect(SAVE_FAILED_MESSAGE).toBe('儲存失敗');
    expect(await submitPrototypeRegistration(FILLED_VALUES, 'fail')).toEqual({ kind: 'failed', message: '儲存失敗' });
  });
});

describe('登錄物件原型的狀況', () => {
  const formOf = (state?: string) => propertyNewPrototype(state).form!;
  it('五種狀況各有自己的網址；不認得的值當成一般', () => {
    expect(PROPERTY_NEW_SITUATIONS).toEqual(['normal', 'invalid', 'submitting', 'failed', 'forbidden']);
    const current = (state?: string) => {
      const s = propertyNewPrototype(state).situations;
      return s && 'current' in s ? s.current : undefined;
    };
    for (const id of PROPERTY_NEW_SITUATIONS) expect(current(id)).toBe(id);
    expect(current('x')).toBe('normal');
  });

  it('一般是空白的表單；欄位錯誤是按過送出的空白表單；送出中與送出失敗帶著已填的內容', () => {
    expect(formOf().initialValues).toEqual(INITIAL_VALUES);
    expect(formOf().start).toEqual({});
    expect(formOf('invalid').start).toEqual({ showErrors: true });
    expect(formOf('submitting')).toMatchObject({ initialValues: FILLED_VALUES, start: { submitting: true } });
    expect(formOf('failed')).toMatchObject({ initialValues: FILLED_VALUES, start: { failure: SAVE_FAILED_MESSAGE } });
    for (const state of [undefined, 'submitting', 'failed']) expect(formOf(state).pristineValues).toEqual(INITIAL_VALUES);
  });

  it('沒有權限時的原因和正式頁相同，不放動作', () => {
    expect(formOf('forbidden').unavailable).toBe('目前的身分沒有登錄物件的權限。請從左上角切換身分，或回到不動產。');
  });

  it('標題、按鈕與取消的去處照正式頁；網址留在原型裡', () => {
    const view = propertyNewPrototype();
    expect(view.title).toBe('登錄物件');
    expect(view.form?.submit?.label).toBe('送出登錄申請');
    expect(view.form?.cancel?.label).toBe('取消');
    expect(view.form?.cancel?.href.endsWith('/prototypes/properties')).toBe(true);
    expect(view.parent).toMatchObject({ label: '不動產' });
  });
});
