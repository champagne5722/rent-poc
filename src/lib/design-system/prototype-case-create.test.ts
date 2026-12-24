import { describe, expect, it } from 'vitest';
import { resolve, visibleFields } from '@/components/reui/templates/form-fields';
import { CASES_PROTOTYPE_HREF } from './prototype-cases';
import { formErrors } from '@/components/reui/templates/form-fields';
import { ASSET_REQUIRED, CREATE_CASE_ASSETS, CREATE_CASE_SITUATIONS, createCaseStart, createCaseView, submitPrototypeCase } from './prototype-case-create';

// 新增案件對話框的原型（#1354）：選項、說明與擋下的原因照正式的對話框（components/case-create/CreateCaseDialog.tsx、CreateCaseForm.tsx）。
// 規則來自正式的純函式（businessOptions、assetChoices、availableCaseKinds、caseKindBlocks），期望的文字照正式的原始碼逐字寫下。

const assetId = (title: string) => CREATE_CASE_ASSETS.find((a) => a.address === title)!.id;
const view = (values: Record<string, string>, ctx = {}) => createCaseView({ asset: '', kind: 'lease', source: '', ...values }, ctx);
const labels = (v: ReturnType<typeof view>) => visibleFields(v.groups, v.values).map((f) => f.label);
const options = (v: ReturnType<typeof view>, name: string) => {
  const f = visibleFields(v.groups, v.values).find((x) => x.name === name)!;
  return f.kind === 'select' ? resolve(f.options, v.values).map((o) => o.label) : [];
};

describe('新增案件原型的欄位', () => {
  it('從案件列表打開：資產與業務兩個欄位；還沒選資產時送出鈕可以按（F10），按下後資產欄位顯示必填的錯誤', () => {
    const v = view({});
    expect(labels(v)).toEqual(['資產', '業務']);
    expect(v.canSubmit).toBe(true);
    expect(v.notice).toBeNull();
    expect(v.input).toBeNull();
    expect(ASSET_REQUIRED).toBe('請選資產');
    expect(formErrors(v.groups, v.values)).toEqual({ asset: '請選資產' });
    expect(formErrors(view({ asset: assetId('林森北路 380 號 12 樓') }).groups, { asset: 'asset-1', kind: 'lease', source: '' })).toEqual({});
    expect(v.submitLabel).toBe('新增租賃案件');
    expect(v.title).toBe('新增案件');
    expect(v.description).toBe('建立後進入合約草稿，在草稿填寫內容。');
  });

  it('沒有核對的資產照樣列出並寫「（尚未核對）」，選了之後寫出正式的原因與去處', () => {
    expect(options(view({}), 'asset')).toContain('長安東路一段 18 號 6 樓（尚未核對）');
    const v = view({ asset: assetId('長安東路一段 18 號 6 樓') });
    expect(v.notice?.message).toBe('物件尚未通過平台的文件核對');
    expect(v.notice?.link?.label).toBe('查看物件的核對狀態');
    expect(v.notice?.link?.href.startsWith('/settings/design-system/prototypes/properties/')).toBe(true);
    expect(v.canSubmit).toBe(false);
  });

  it('業務的選項照案件種類的固定順序；有已接受的包租申請才列包租', () => {
    expect(options(view({}), 'kind')).toEqual(['租賃案件', '委託管理案件', '委託租賃案件', '包租案件', '轉租案件']);
  });

  it('沒有已接受的委託管理申請：寫正式的原因，去處是申請', () => {
    const v = view({ asset: assetId('南京東路五段 250 號 9 樓'), kind: 'management' });
    expect(v.notice?.message).toBe('這件資產沒有已接受的委託管理申請。委託管理案件由受託的業者從已接受的申請建立。');
    expect(v.notice?.link?.label).toBe('前往申請');
    expect(v.canSubmit).toBe(false);
  });

  it('代管的租賃案件沒有生效的委託管理案件：照正式的建立規則擋下', () => {
    const v = view({ asset: assetId('新竹市東區光復路二段 101 號 11 樓'), kind: 'lease' });
    expect(v.notice?.message).toBe('代管案件必須連到有效的委託管理案件，且委託標的必須涵蓋這個租賃單位。');
    expect(v.canSubmit).toBe(false);
  });

  it('轉租沒有生效的包租案件：寫正式的原因', () => {
    const v = view({ asset: assetId('民生東路二段 88 號 3 樓之 2'), kind: 'sublease' });
    expect(v.notice?.message).toBe('這件資產沒有生效的包租案件。轉租必須連到已生效、包租合約已簽完的包租案件。');
    expect(v.note).toBe('包租案件的租期會帶入轉租合約，在草稿不能修改。');
  });

  it('委託管理從已接受的申請建立：說明照正式的文字，可以送出', () => {
    const v = view({ asset: assetId('新竹市東區光復路二段 101 號 11 樓'), kind: 'management' });
    expect(v.notice).toBeNull();
    expect(v.note).toBe('委託管理案件涵蓋申請在這件資產的 1 個租賃單位。委託人、受託人與標的由申請帶入，在草稿不能修改。');
    expect(v.canSubmit).toBe(true);
    expect(v.submitLabel).toBe('新增委託管理案件');
  });

  it('委託租賃的申請涵蓋兩個租賃單位：多出「來源申請」，換來源時說明跟著換', () => {
    const asset = assetId('臺中市西屯區市政路 500 號 18 樓');
    const v = view({ asset, kind: 'letting_mandate' });
    expect(labels(v)).toEqual(['資產', '業務', '來源申請']);
    expect(options(v, 'source')).toEqual(['2026-11-15 接受・A 房', '2026-11-15 接受・B 房']);
    expect(v.note).toBe('委託租賃案件針對租賃單位「A 房」。委託人、受託人與標的由申請帶入，在草稿不能修改。');
    const b = view({ asset, kind: 'letting_mandate', source: v.values.source.replace(/[^/]+$/, 'ru-4b') });
    expect(b.note).toContain('「B 房」');
  });

  it('唯讀的身分：寫正式的原因，不能送出', () => {
    const v = view({ asset: assetId('林森北路 380 號 12 樓') }, { canCreate: false });
    expect(v.notice?.message).toBe('你的角色是唯讀，沒有新增案件的權限。需要新增時，請洽組織管理員調整角色。');
    expect(v.canSubmit).toBe(false);
  });

  it('送出中：按鈕字和正式的對話框相同，不能再送', () => {
    const v = view({ asset: assetId('林森北路 380 號 12 樓') }, { pending: true });
    expect(v.submitLabel).toBe('新增中');
    expect(v.canSubmit).toBe(false);
  });
});

describe('新增案件原型的送出', () => {
  it('送出後到那一件案件的詳情原型', async () => {
    const v = view({ asset: assetId('林森北路 380 號 12 樓') });
    expect(await submitPrototypeCase(v.input!, 'ok')).toEqual({ kind: 'done', href: `${CASES_PROTOTYPE_HREF}/case-20` });
  });

  it('送出失敗：原因照正式的對話框，留在對話框', async () => {
    const v = view({ asset: assetId('林森北路 380 號 12 樓') });
    expect(await submitPrototypeCase(v.input!, 'fail')).toEqual({ kind: 'failed', notice: { message: '網路連線失敗，請檢查連線後再試' } });
  });

  it('每一個能送出的組合都有要去的案件', () => {
    for (const asset of CREATE_CASE_ASSETS) {
      for (const kind of ['lease', 'management', 'letting_mandate', 'master_lease', 'sublease']) {
        const v = view({ asset: asset.id, kind });
        if (v.canSubmit) expect(v.input?.destination, `${asset.address} ${kind}`).toMatch(/^case-\d+$/);
      }
    }
  });
});

describe('新增案件原型的狀況', () => {
  it('五種狀況；不認得的值當成一般', () => {
    expect(CREATE_CASE_SITUATIONS).toEqual(['normal', 'invalid', 'submitting', 'failed', 'forbidden']);
    expect(createCaseStart('x')).toEqual(createCaseStart('normal'));
    expect(createCaseStart('normal')).toMatchObject({ values: { asset: '' }, pending: false, canCreate: true });
    expect(view(createCaseStart('invalid').values).notice?.message).toBe('物件尚未通過平台的文件核對');
    expect(createCaseStart('submitting')).toMatchObject({ pending: true });
    expect(createCaseStart('failed').serverNotice?.message).toBe('網路連線失敗，請檢查連線後再試');
    expect(createCaseStart('forbidden').canCreate).toBe(false);
  });
});
