import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FILLED_VALUES, propertyNewPrototype } from '@/lib/design-system/prototype-property-new';
import { createCaseView } from '@/lib/design-system/prototype-case-create';
import { SAVE_FAILED_MESSAGE } from '@/lib/properties/editor-form';
import DashboardFormTemplate, { type DashboardFormTemplateProps } from './DashboardFormTemplate';
import FormFields from './FormFields';
import PrototypeTemplate from './PrototypeTemplate';

// 表單頁的版型與欄位（#1354）的伺服器端結構。焦點、離開前的確認與只用鍵盤送出由 e2e/flows/design-system-prototypes.e2e.ts 驗。

vi.mock('next/navigation', async (orig) => ({ ...(await orig<typeof import('next/navigation')>()), useRouter: () => ({ push: () => undefined, replace: () => undefined }) }));

const view = (state?: string) => propertyNewPrototype(state);
const html = (state?: string, extra: Partial<DashboardFormTemplateProps> = {}) => {
  const v = view(state);
  return renderToStaticMarkup(createElement(DashboardFormTemplate, { ...v.form!, title: v.title, shell: v.shell, parent: v.parent!, ...extra }));
};
const tagWithId = (out: string, id: string) => out.match(new RegExp(`<[a-z]+[^>]*id="${id}"[^>]*>`))?.[0] ?? '';

describe('表單頁的版型', () => {
  it('寫出 data-template="form" 與官方外框；頁首是唯一的 h1，兩組欄位各有標題', () => {
    const out = html();
    expect(out).toContain('data-template="form"');
    expect(out).toContain('data-official=""');
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect([...out.matchAll(/data-slot="field-legend"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(['基本資料', '建號']);
  });

  it('每個欄位都有看得到的標籤，標籤指向控制項', () => {
    const out = html();
    for (const label of ['物件名稱', '完整地址', '型態', '坪數', '預設租金（元/月）', '備註', '縣市', '鄉鎮市區', '段小段', '建號', '分號', '緯度（選填）', '經度（選填）']) {
      const m = out.match(new RegExp(`<label[^>]*for="([^"]+)"[^>]*>(?:<span[^>]*>\\*</span>)?${label.replace(/[()（）/]/g, '\\$&')}</label>`));
      expect(m, label).not.toBeNull();
      expect(tagWithId(out, m![1]), label).not.toBe('');
    }
  });

  // frontend-guidance F2：自寫的欄位有 name。Radix Select 的 name 寫在隱藏的原生選單上
  it('每個控制項都有 name，值是欄位的名稱', () => {
    const out = html();
    const controls = [...out.matchAll(/<(?:input|textarea)\b[^>]*>/g)].map((m) => m[0]);
    expect(controls).toHaveLength(9);
    for (const tag of controls) expect(tag, tag).toMatch(/ name="[^"]+"/);
    for (const name of ['name', 'address', 'size', 'default_rent', 'note', 'anchor.key.buildingNo', 'anchor.latitude']) expect(out).toContain(` name="${name}"`);
    // 選單：隱藏的原生選單帶 name，和觸發鈕的 id 對應的欄位同名
    for (const name of ['type', 'anchor.key.city', 'anchor.key.town', 'anchor.key.section']) expect(out).toContain(` name="${name}"`);
  });

  it('必填欄位看得出必填：標籤前有對輔助科技隱藏的星號，控制項帶 aria-required；選填欄位都沒有', () => {
    const out = html();
    const required = ['name', 'address', 'anchor-key-city', 'anchor-key-town', 'anchor-key-section', 'anchor-key-buildingNo'];
    for (const id of required) {
      expect(tagWithId(out, `property-new-${id}`), id).toContain('aria-required="true"');
      expect(out, id).toMatch(new RegExp(`<label[^>]*for="property-new-${id}"[^>]*><span aria-hidden="true"[^>]*>\\*</span>`));
    }
    for (const id of ['type', 'size', 'default_rent', 'note', 'anchor-key-subNo', 'anchor-latitude', 'anchor-longitude']) {
      expect(tagWithId(out, `property-new-${id}`), id).not.toContain('aria-required');
      expect(out, id).not.toMatch(new RegExp(`<label[^>]*for="property-new-${id}"[^>]*><span`));
    }
    expect(out.match(/<span aria-hidden="true"[^>]*>\*<\/span>/g)).toHaveLength(required.length);
  });

  it('送出在左、取消在右；送出是唯一的主要按鈕，取消是連結', () => {
    const out = html();
    const actions = out.slice(out.indexOf('data-slot="form-actions"'));
    expect(actions.indexOf('送出登錄申請')).toBeLessThan(actions.indexOf('取消'));
    expect(out.match(/data-slot="button"[^>]*data-variant="default"|data-variant="default"[^>]*data-slot="button"/g)).toHaveLength(1);
    expect(actions).toMatch(/<a[^>]*href="\/settings\/design-system\/prototypes\/properties"[^>]*>取消<\/a>/);
  });

  it('欄位錯誤：錯的欄位標成無效，錯誤訊息用 aria-describedby 關聯到控制項', () => {
    const out = html('invalid');
    for (const [name, message] of [['name', '請輸入名稱'], ['address', '請輸入地址'], ['anchor-key-city', '請選縣市'], ['anchor-key-buildingNo', '請填建號']]) {
      const control = tagWithId(out, `property-new-${name}`);
      expect(control, name).toContain('aria-invalid="true"');
      expect(control, name).toContain(`property-new-${name}-error`);
      expect(tagWithId(out, `property-new-${name}-error`) + out.split(`id="property-new-${name}-error"`)[1]?.slice(0, 80)).toContain(message);
    }
    expect(tagWithId(out, 'property-new-note')).not.toContain('aria-invalid="true"');
  });

  // Radix Select 預設在瀏覽器端才畫選到的字；FormFields 把它當 children 傳入，伺服端渲染就有（預設的型態「整層住家」）
  it('選單選到的字在伺服端渲染就畫出來，沒選時畫提示文字', () => {
    const out = html();
    const type = out.slice(out.indexOf('id="property-new-type"'));
    expect(type.slice(0, type.indexOf('</button>'))).toContain('整層住家');
    const city = out.slice(out.indexOf('id="property-new-anchor-key-city"'));
    expect(city.slice(0, city.indexOf('</button>'))).toContain('選縣市');
  });

  it('一般的狀況沒有錯誤訊息', () => {
    const out = html();
    expect(out).not.toContain('data-slot="field-error"');
    expect(out).not.toContain('aria-invalid="true"');
  });

  it('送出中：送出鈕停用並轉圈', () => {
    const out = html('submitting');
    const submit = out.match(/<button[^>]*type="submit"[^>]*>/)![0];
    expect(submit).toContain('disabled');
    expect(submit).toContain('aria-busy="true"');
    expect(out).toContain('data-slot="spinner"');
    expect(html()).not.toContain('data-slot="spinner"');
  });

  it('送出失敗：已填的內容留著，原因寫在按鈕上方的狀態區', () => {
    const out = html('failed');
    expect(tagWithId(out, 'property-new-name')).toContain(`value="${FILLED_VALUES.name}"`);
    const status = out.slice(out.indexOf('role="status" aria-live="polite"'));
    // 原因是正式頁在連不上或伺服器錯誤時顯示的那一句
    expect(status.indexOf(SAVE_FAILED_MESSAGE)).toBeGreaterThan(-1);
    expect(status.indexOf(SAVE_FAILED_MESSAGE)).toBeLessThan(status.indexOf('data-slot="form-actions"'));
    // 原因那一則可以接收焦點（送出失敗後焦點移到這裡）
    expect(status).toMatch(/<div[^>]*tabindex="-1"[^>]*role="note"|<div[^>]*role="note"[^>]*tabindex="-1"/);
  });

  it('沒有權限：保留標題，寫原因，沒有欄位也沒有動作', () => {
    const out = html('forbidden');
    expect(out).toContain('<h1');
    expect(out).toContain('目前的身分沒有登錄物件的權限。請從左上角切換身分，或回到不動產。');
    expect(out).not.toContain('<form');
    expect(out).not.toContain('送出登錄申請');
  });

  it('展示站的身分不對：不顯示任何資料', () => {
    const out = html(undefined, { notice: '只有平台營運者身分能開啟設計系統。' });
    expect(out).toContain('只有平台營運者身分能開啟設計系統。');
    expect(out).not.toContain('<form');
    expect(out).not.toContain('<h1');
  });

  it('原型的版型：最上面標示原型與假資料，可以切換五種狀況', () => {
    const out = renderToStaticMarkup(createElement(PrototypeTemplate, view()));
    expect(out).toContain('data-slot="prototype-banner"');
    expect(out).toContain('原型，假資料');
    for (const label of ['一般', '欄位錯誤', '送出中', '送出失敗', '沒有權限']) expect(out).toContain(`>${label}</button>`);
    expect(out).toContain('data-template="form"');
  });
});

describe('對話框與整頁共用的欄位', () => {
  it('新增案件的欄位用同一份 FormFields：資產與業務兩個選單，標籤指向控制項', () => {
    const v = createCaseView({ asset: '', kind: 'lease', source: '' });
    const out = renderToStaticMarkup(createElement(FormFields, { idPrefix: 'create-case', groups: v.groups, values: v.values, errors: {}, onChange: () => undefined, onBlur: () => undefined }));
    expect(out).toMatch(/<label[^>]*for="create-case-asset"[^>]*><span[^>]*>\*<\/span>資產<\/label>/);
    expect(out).toMatch(/<label[^>]*for="create-case-kind"[^>]*>業務<\/label>/);
    expect(tagWithId(out, 'create-case-asset')).toContain('data-slot="select-trigger"');
    expect(out).not.toContain('來源申請');
    expect(out).not.toContain('field-legend');
  });
});
