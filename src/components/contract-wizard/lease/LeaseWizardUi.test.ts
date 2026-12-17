// @vitest-environment node
import { createElement } from 'react';
import { Form } from 'antd';
import dayjs from 'dayjs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialFieldsFor } from '@/lib/contract-types';
import { partyLabels, type ContractType } from '@/lib/labels';
import { LEASE_SCOPE_TEXT, SUBLEASE_MAILING_ADDRESS_LABEL, SUBLEASE_MAILING_ADDRESS_TEXT } from '@/lib/labels/lease-family-labels';
import type { AnnexMovable } from '@/lib/equipment';
import type { EquipmentAnnexRow, Property } from '@/lib/types';
import { annexPickOptions, EMPTY_ANNEX_TEXT } from './EquipmentAnnexEditor';
import { createLeaseWizardUi, type LeaseUiFields } from './LeaseWizardUi';

// 建約精靈第 ② 步與確認頁的租賃類畫面（MIL-211 畫面段甲）：包租與轉租的租賃範圍、轉租的次承租人通訊地址。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字與結構。表單值由使用者輸入決定，這裡看的是第一次渲染。

const PROPERTY: Property = {
  id: '01HZ0000000000000000000007',
  rental_unit_id: '01HZ0000000000000000000008',
  unit: null,
  archived_at: null,
  anchor: null,
  verification_status: 'verified',
  stage: 'property',
  source: null,
  name: '信義小宅',
  address: '台北市信義區松仁路 1 號',
  type: '套房',
  size: 12.5,
  default_rent: 18000,
  note: '',
  equipment: [],
  created_at: '2026-01-01 00:00:00',
  updated_at: null,
};

const fieldsOf = (type: ContractType, terms?: LeaseUiFields['terms']): LeaseUiFields => ({
  ...(initialFieldsFor(type, { property: PROPERTY }) as LeaseUiFields),
  landlordName: '位置一號',
  landlordEmail: 'a@example.com',
  tenantName: '位置二號',
  tenantEmail: 'b@example.com',
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  ...(terms ? { terms } : {}),
});

function Step({ type, fields }: { type: ContractType; fields: LeaseUiFields }) {
  const [form] = Form.useForm();
  const ui = createLeaseWizardUi(type);
  return createElement(ui.FieldsStep, {
    form,
    contractId: '01HZ0000000000000000000009',
    fields,
    labels: partyLabels(type),
    lockedPartyRoles: [],
    practitionerSlot: null,
    onFieldsChange: () => undefined,
    onDirty: () => undefined,
    mandateItems: [],
  });
}

const render = (type: ContractType, terms?: LeaseUiFields['terms']) => renderToStaticMarkup(createElement(Step, { type, fields: fieldsOf(type, terms) }));

describe('第 ② 步：次承租人通訊地址', () => {
  it('轉租合約有必填的通訊地址欄位，標籤、說明與 autocomplete 都在', () => {
    const html = render('sublease');
    expect(html).toContain(SUBLEASE_MAILING_ADDRESS_LABEL);
    expect(html).toContain(SUBLEASE_MAILING_ADDRESS_TEXT.hint);
    const input = html.match(/<input[^>]*id="terms_partyB_mailingAddress"[^>]*>/)?.[0] ?? '';
    expect(input).toContain('autoComplete="street-address"');
    expect(input).toContain('aria-required="true"');
  });

  it('租賃合約與包租合約沒有這個欄位', () => {
    expect(render('lease')).not.toContain(SUBLEASE_MAILING_ADDRESS_LABEL);
    expect(render('master_lease')).not.toContain(SUBLEASE_MAILING_ADDRESS_LABEL);
  });

  it('畫面只用法定稱謂，不印甲方、乙方', () => {
    expect(render('sublease')).not.toMatch(/甲方|乙方/);
    expect(render('master_lease')).not.toMatch(/甲方|乙方/);
  });
});

describe('第 ② 步：租賃範圍', () => {
  it('包租與轉租合約有租賃範圍卡，兩個選項在', () => {
    for (const type of ['master_lease', 'sublease'] as const) {
      const html = render(type);
      expect(html).toContain(LEASE_SCOPE_TEXT.card);
      expect(html).toContain(LEASE_SCOPE_TEXT.whole);
      expect(html).toContain(LEASE_SCOPE_TEXT.part);
    }
  });

  it('租賃合約沒有租賃範圍卡', () => {
    expect(render('lease')).not.toContain(LEASE_SCOPE_TEXT.whole);
  });
});

describe('表單值與欄位快照互轉', () => {
  const ui = createLeaseWizardUi('sublease');

  it('載入：草稿的 terms 帶進表單', () => {
    const values = ui.formValuesOf(fieldsOf('sublease', { scope: 'part', scopeNote: '二樓東側', partyB: { mailingAddress: '台北市某路 1 號' } })) as { terms: unknown };
    expect(values.terms).toEqual({ scope: 'part', scopeNote: '二樓東側', partyB: { mailingAddress: '台北市某路 1 號' } });
  });

  it('租賃合約的表單值沒有 terms，併回時也不加', () => {
    const lease = createLeaseWizardUi('lease');
    const base = fieldsOf('lease');
    expect(lease.formValuesOf(base)).not.toHaveProperty('terms');
    const merged = lease.mergeFormValues(base, { ...lease.formValuesOf(base), startDate: dayjs('2027-01-01'), endDate: dayjs('2027-12-31') });
    expect(merged).not.toHaveProperty('terms');
  });

  it('併回：通訊地址寫進 terms.partyB.mailingAddress，其餘選項保留', () => {
    const base = fieldsOf('sublease', { rentPaymentMethod: 'cash', partyB: { phone: '0912' } });
    const merged = ui.mergeFormValues(base, {
      ...ui.formValuesOf(base),
      startDate: dayjs('2027-01-01'),
      endDate: dayjs('2027-12-31'),
      terms: { scope: 'whole', partyB: { mailingAddress: '台北市某路 1 號' } },
    });
    expect(merged.terms).toEqual({ rentPaymentMethod: 'cash', scope: 'whole', partyB: { phone: '0912', mailingAddress: '台北市某路 1 號' } });
  });
});

describe('確認頁摘要', () => {
  const summary = (type: ContractType, terms?: LeaseUiFields['terms']) => {
    const ui = createLeaseWizardUi(type);
    const items = ui.summaryItems(fieldsOf(type, terms), { labels: partyLabels(type), contractId: 'c', mandateItems: [] });
    return items.map((item) => ({ key: String(item.key), label: String(item.label), children: item.children }));
  };

  it('轉租合約列出租賃範圍與次承租人通訊地址，沒填顯示破折號', () => {
    const rows = summary('sublease', { scope: 'part', scopeNote: '二樓東側', partyB: { mailingAddress: '台北市某路 1 號' } });
    expect(rows.find((r) => r.key === 'scope')?.children).toBe(LEASE_SCOPE_TEXT.summaryPart('二樓東側'));
    expect(rows.find((r) => r.key === 'partyBAddress')).toMatchObject({ label: SUBLEASE_MAILING_ADDRESS_LABEL, children: '台北市某路 1 號' });
    expect(summary('sublease').find((r) => r.key === 'partyBAddress')?.children).toBe('—');
  });

  it('包租合約只列租賃範圍，租賃合約都不列', () => {
    expect(summary('master_lease').map((r) => r.key)).toContain('scope');
    expect(summary('master_lease').map((r) => r.key)).not.toContain('partyBAddress');
    expect(summary('lease').map((r) => r.key)).not.toContain('scope');
  });
});

// 轉租的乙方在精靈畫面叫「次承租人」（MIL-263 段一）。合約 PDF 與條文的稱謂不變，仍然是 partyLabels 的「承租人」。
describe('轉租精靈的乙方稱謂：次承租人', () => {
  it('第 ② 步的姓名與 Email 欄位、必填訊息都寫次承租人', () => {
    const html = render('sublease');
    expect(html).toContain('次承租人姓名');
    expect(html).toContain('次承租人 Email');
    // 沒有單獨的「承租人姓名」標籤（「次承租人姓名」含這四個字，所以排除前面是「次」的）
    expect(html).not.toMatch(/(?<!次)承租人(姓名| Email)/);
  });

  it('確認頁摘要的乙方標題是次承租人，甲方不變', () => {
    const ui = createLeaseWizardUi('sublease');
    const items = ui.summaryItems(fieldsOf('sublease'), { labels: partyLabels('sublease'), contractId: 'c', mandateItems: [] });
    expect(items.find((item) => item.key === 'tenant')?.label).toBe('次承租人');
    expect(items.find((item) => item.key === 'landlord')?.label).toBe('包租業');
  });

  it('租賃合約與包租合約的欄位稱謂不變', () => {
    expect(render('lease')).toContain('承租人姓名');
    expect(render('lease')).not.toContain('次承租人');
    expect(render('master_lease')).toContain('包租業姓名');
    expect(render('master_lease')).not.toContain('次承租人');
    const items = createLeaseWizardUi('lease').summaryItems(fieldsOf('lease'), { labels: partyLabels('lease'), contractId: 'c', mandateItems: [] });
    expect(items.find((item) => item.key === 'tenant')?.label).toBe('承租人');
  });

  it('合約 PDF 與條文用的稱謂沒有變：partyLabels 的乙方仍是承租人', () => {
    expect(partyLabels('sublease')).toMatchObject({ partyA: '包租業', partyB: '承租人', partyAFull: '甲方（包租業）', partyBFull: '乙方（承租人）' });
  });
});

describe('第 ② 步：設備附件（#516）', () => {
  it('三種租賃類合約都能加列與登記新動產；沒有設備時寫明合約會寫什麼、先做什麼', () => {
    for (const type of ['lease', 'master_lease', 'sublease'] as const) {
      const html = render(type);
      expect(html, type).toContain(EMPTY_ANNEX_TEXT);
      expect(html, type).toContain('登記新動產');
      expect(html, type).toContain('挑一件動產加列');
    }
  });

  it('每一列顯示項目與提供者，項目不是輸入框，控制項有可讀的名稱', () => {
    const row: EquipmentAnnexRow = { movableId: '01MVB0000000000000BHVEJFKE', provider: 'owner', name: '冷氣', quantity: 2, repair: 'landlord', note: '' };
    const html = renderToStaticMarkup(createElement(Step, { type: 'lease', fields: { ...fieldsOf('lease'), equipmentAnnex: [row] } }));
    expect(html).toContain('產權擁有方');
    for (const label of ['冷氣的數量', '冷氣的修繕責任', '冷氣的備註', '從附件移除冷氣']) expect(html).toContain(`aria-label="${label}"`);
    expect(html).not.toContain('value="冷氣"');
  });

  it('加列選單只列還沒在附件裡的動產，依提供者分組，沒有第二種來源時不顯示空的分組', () => {
    const own: AnnexMovable = { movableId: 'A', provider: 'host', kindName: '冷氣', model: '大金', quantity: 2, nature: 'physical' };
    const owners: AnnexMovable = { movableId: 'B', provider: 'owner', kindName: '冰箱', model: null, quantity: 1, nature: 'physical' };
    const taken = [{ movableId: 'B' }] as EquipmentAnnexRow[];
    expect(annexPickOptions([own, owners], [])).toEqual([
      { label: '主辦組織', options: [{ value: 'A', label: '冷氣（大金） ×2' }] },
      { label: '產權擁有方', options: [{ value: 'B', label: '冰箱' }] },
    ]);
    expect(annexPickOptions([own, owners], taken).map((g) => g.label)).toEqual(['主辦組織']);
  });
});
