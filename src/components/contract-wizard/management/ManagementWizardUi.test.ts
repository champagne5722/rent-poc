// @vitest-environment node
import { createElement } from 'react';
import { Form } from 'antd';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { partyLabels } from '@/lib/labels';
import { NOTICE_FIELDS, NOTICE_ITEMS } from '@/lib/management-notice-fixtures';
import { MANDATOR_CONTACT_STATUS } from '@/lib/labels/management-wizard-labels';
import type { MandateItem } from '@/lib/mandate-schedule';
import type { ContractPartyRole, ManagementContractFields } from '@/lib/types';
import { managementWizardUi } from './ManagementWizardUi';

// 建約精靈第 ② 步與確認頁的委託管理畫面（MIL-212 畫面段甲）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字與結構。表單值由使用者輸入決定，這裡看的是第一次渲染。

const DRAFT: ManagementContractFields = {
  ...NOTICE_FIELDS,
  managementTerms: undefined,
  statusAnnex: undefined,
  mandatorContact: undefined,
  extra: '',
};

function Step({ fields, locked = ['party_a'] }: { fields: ManagementContractFields; locked?: ContractPartyRole[] }) {
  const [form] = Form.useForm();
  return createElement(managementWizardUi.FieldsStep, {
    form,
    fields,
    labels: partyLabels('management'),
    lockedPartyRoles: locked,
    practitionerSlot: null,
    onFieldsChange: () => undefined,
    onDirty: () => undefined,
    mandateItems: NOTICE_ITEMS.map((item): MandateItem => ({ ...item, scopes: ['repair', 'handover'] })),
  });
}

const render = (fields: ManagementContractFields, locked?: ContractPartyRole[]) => renderToStaticMarkup(createElement(Step, { fields, locked }));

describe('第 ② 步：當事人', () => {
  it('委託人的姓名與 Email 停用並說明由申請帶入，畫面只用法定稱謂', () => {
    const html = render(DRAFT);
    expect(html).toContain('委託人姓名');
    expect(html).toContain('由申請帶入，不能修改');
    expect(html).toMatch(/<input[^>]*id="mandatorName"[^>]*disabled/);
    expect(html).toMatch(/<input[^>]*id="mandatorEmail"[^>]*disabled/);
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('伺服器沒有鎖委託人時，欄位可編輯', () => {
    const html = render(DRAFT, []);
    expect(html).not.toMatch(/<input[^>]*id="mandatorName"[^>]*disabled/);
  });
});

describe('第 ② 步：範本 v3 的欄位', () => {
  const html = render(DRAFT);

  it('平台帶入的欄位唯讀，標明由平台帶入，沒有輸入框', () => {
    expect(html).toContain('由平台帶入');
    expect(html).toContain('北辰租賃住宅管理股份有限公司');
    expect(html).toContain('12345678');
    expect(html).toContain('陳怡君');
    expect(html).toContain('信義段一小段 123 建號');
    expect(html).not.toMatch(/id="mandatary_entityName"|id="mandatary_taxId"|id="manager_name"|id="manager_certificateNo"/);
  });

  it('受託人與管理人員由業者填的欄位有輸入框，電話與地址設 autocomplete', () => {
    expect(html).toContain('受託人代表人姓名');
    expect(html).toContain('受託人營業地址');
    expect(html).toContain('租賃住宅管理人員通訊地址');
    expect(html).toMatch(/autocomplete="tel"/i);
    expect(html).toMatch(/autocomplete="street-address"/i);
  });

  it('報酬的給付、委託管理項目、催收與交付、電子通知各有一張卡', () => {
    for (const title of ['報酬的給付', '委託管理項目', '催收與交付', '電子通知與其他約定', '委託標的的標示與範圍', '委託管理標的現況確認書']) {
      expect(html).toContain(title);
    }
    expect(html).toContain('固定七項');
    expect(html).toContain('收取租金');
    expect(html).toContain('管理押金');
    expect(html).toContain('向承租人催收（繳）租金及相關費用');
  });

  it('電子通知兩個勾選都不預先勾', () => {
    expect(html).toContain('同意以契約記載的電子郵件信箱作為書面通知');
    expect(html).toContain('同意以平台站內通知作為書面通知');
    expect(html).not.toContain('ant-checkbox-wrapper-checked');
  });

  it('現況確認書列出十二個項目', () => {
    expect(html).toContain('未登記之改建、增建、加建或違建');
    expect(html).toContain('附屬設備項目');
    expect((html.match(/的備註"/g) ?? []).length).toBe(12);
  });

  it('審閱期的文案只說明記錄時間，不寫滿三日才能簽', () => {
    expect(html).toContain('交付滿三個曆日後才能線上送簽');
    expect(html).not.toMatch(/滿三日|滿 3 日|三日後/);
  });
});

describe('第 ② 步：委託標的清單唯讀', () => {
  const html = render(DRAFT);

  it('每個租賃單位一個區塊，列出名稱、門牌、委託範圍與建號', () => {
    expect(html).toContain('信義小宅');
    expect(html).toContain('台北市信義區松仁路 1 號 5 樓');
    expect(html).toContain('大安套房');
    expect(html).toContain('委託範圍');
    expect(html).toContain('修繕、點交');
  });

  it('沒有加入物件的選單、沒有逐列勾選委託範圍、沒有移除按鈕', () => {
    expect(html).not.toContain('選擇租賃單位');
    expect(html).not.toContain('加入物件');
    expect(html).not.toMatch(/aria-label="移除/);
    // 委託範圍四項的名稱只出現在由項目推導的文字，不是逐列的勾選
    expect(html).not.toContain('押金管理');
  });

  it('他項權利、查封與委託管理的範圍必須明選：有選項、有必填標記，沒有預先選取', () => {
    expect(html).toContain('信義小宅：有無設定他項權利');
    expect(html).toContain('信義小宅：有無查封登記');
    expect(html).toContain('信義小宅：委託管理的範圍');
    expect(html).not.toContain('ant-radio-wrapper-checked');
  });
});

describe('第 ② 步：委託人填的資料（業者唯讀）', () => {
  it('還沒填：顯示尚未填寫與通知委託人的提示', () => {
    const html = render(DRAFT);
    expect(html).toContain('委託人填寫的資料');
    expect(html).toContain(MANDATOR_CONTACT_STATUS.emptyHint);
    expect(html).toContain('尚未填寫，請通知委託人登入平台，到資產總覽的這個案件填寫');
    expect(html).toContain('委託人戶籍地址');
  });

  it('委託人是代辦帳號（保留網域的 email）：沒有人能登入，提示改成請屋主補填（MIL-265）', () => {
    const html = render({ ...DRAFT, mandatorEmail: 'owner-01abc@proxy.invalid' });
    expect(html).toContain('委託人是代辦帳號，沒有人能登入填寫');
    expect(html).toContain('屋主聯絡資料');
    expect(html).not.toContain(MANDATOR_CONTACT_STATUS.emptyHint);
  });

  it('已填：顯示三個值與已填寫，沒有提示', () => {
    const html = render({ ...DRAFT, mandatorContact: NOTICE_FIELDS.mandatorContact });
    expect(html).toContain('已填寫');
    expect(html).toContain('新北市板橋區文化路 3 號');
    expect(html).toContain('台北市中山區南京東路 4 號');
    expect(html).toContain('0912-345-678');
    expect(html).not.toContain(MANDATOR_CONTACT_STATUS.emptyHint);
  });

  it('只填了一部分仍算尚未填寫', () => {
    const html = render({ ...DRAFT, mandatorContact: { registeredAddress: '新北市板橋區文化路 3 號' } });
    expect(html).toContain(MANDATOR_CONTACT_STATUS.emptyHint);
    expect(html).toContain('（未填）');
  });

  it('唯讀：沒有輸入框可以改這三個值', () => {
    expect(render({ ...DRAFT, mandatorContact: NOTICE_FIELDS.mandatorContact })).not.toMatch(/id="mandatorContact/);
  });
});

describe('第 ② 步：範本 v2 的舊草稿', () => {
  const html = render({ ...DRAFT, templateVersion: 2 });
  it('只有基本欄位與唯讀的清單，沒有 v3 的卡', () => {
    expect(html).toContain('委託期間與報酬');
    expect(html).toContain('委託標的清單');
    expect(html).not.toContain('報酬的給付');
    expect(html).not.toContain('委託管理標的現況確認書');
    expect(html).not.toContain('委託人填寫的資料');
  });
});

describe('確認頁', () => {
  it('沒有委託管理專屬的提醒，交付日由共用的審閱期區塊處理，沒有「尚未開放送簽」', () => {
    const html = renderToStaticMarkup(createElement(managementWizardUi.ConfirmNotices, { fields: DRAFT }));
    expect(html).toBe('');
  });

  it('摘要列出管理人員、委託人資料的狀態、選配項目、委託標的、現況確認書與條文說明', () => {
    const items = managementWizardUi.summaryItems(DRAFT, {
      labels: partyLabels('management'),
      contractId: '01HZ0000000000000000000002',
      mandateItems: NOTICE_ITEMS,
    });
    const text = JSON.stringify(items);
    expect(text).toContain('陳怡君');
    expect(text).toContain('尚未填寫');
    expect(text).toContain('依內政部公告的應記載事項逐點撰寫');
    expect(text).not.toContain('簡化示意條文');
    expect(text).toContain('現況確認書');
    expect(text).toContain('委託標的');
  });
});
