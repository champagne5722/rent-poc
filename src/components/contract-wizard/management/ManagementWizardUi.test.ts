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
import PractitionerAssignmentPanel from '@/components/PractitionerAssignmentPanel';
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

type Which = 'parties' | 'content';

function Step({ fields, locked = ['party_a'], which, stepError }: { fields: ManagementContractFields; locked?: ContractPartyRole[]; which: Which; stepError?: string }) {
  const [form] = Form.useForm();
  return createElement(which === 'parties' ? managementWizardUi.PartiesStep : managementWizardUi.ContentStep, {
    stepError,
    form,
    contractId: 'C1',
    fields,
    labels: partyLabels('management'),
    lockedPartyRoles: locked,
    practitionerSlot: null,
    onFieldsChange: () => undefined,
    onDirty: () => undefined,
    mandateItems: NOTICE_ITEMS.map((item): MandateItem => ({ ...item, scopes: ['repair', 'handover'] })),
  });
}

const renderStep = (which: Which, fields: ManagementContractFields, locked?: ContractPartyRole[], stepError?: string) =>
  renderToStaticMarkup(createElement(Step, { fields, locked, which, stepError }));
// 兩步的標記接在一起，看整份委託管理的欄位文字
const render = (fields: ManagementContractFields, locked?: ContractPartyRole[]) => renderStep('parties', fields, locked) + renderStep('content', fields, locked);
const cardTitles = (html: string) => [...html.matchAll(/class="ant-card-head-title"[^>]*>([^<]*)</g)].map((m) => m[1]);
const alertCount = (html: string) => (html.match(/class="ant-alert /g) ?? []).length;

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
    expect(html).toContain('尚未填寫。平台建立草稿時會自動寄站內通知給屋主，屋主在資產總覽的這個案件填寫');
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

describe('各步的卡片與提示框（#261）', () => {
  it('第 1 步「範本」：1 張卡片，唯一的提示框是範本的使用限制，沒有「由受託的業者建立」', () => {
    const html = renderToStaticMarkup(
      createElement(managementWizardUi.PropertyStep, {
        fields: DRAFT,
        routingPanel: null,
        saving: false,
        onFieldsChange: () => undefined,
        onCommitFields: async () => undefined,
      }),
    );
    expect(cardTitles(html)).toEqual(['租賃住宅委託管理契約書']);
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('尚未經法務審閱，不得用於正式簽約');
    expect(html).not.toContain('由受託的業者建立');
  });

  it('第 2 步「雙方與期間」：3 張卡片（雙方、委託期間與報酬、電子通知與其他約定）', () => {
    expect(cardTitles(renderStep('parties', DRAFT))).toEqual(['雙方', '委託期間與報酬', '電子通知與其他約定']);
  });

  it('第 3 步「委託內容」：5 張卡片，順序是委託項目、報酬給付、交付、租賃單位標記、狀態附件', () => {
    expect(cardTitles(renderStep('content', DRAFT))).toEqual([
      '委託管理項目',
      '報酬的給付',
      '催收與交付',
      '委託標的的標示與範圍',
      '委託管理標的現況確認書',
    ]);
  });

  it('範本 v2 的舊草稿：第 2 步 2 張卡片，第 3 步只有委託標的清單', () => {
    const v2 = { ...DRAFT, templateVersion: 2 };
    expect(cardTitles(renderStep('parties', v2))).toEqual(['雙方', '委託期間與報酬']);
    expect(cardTitles(renderStep('content', v2))).toEqual(['委託標的清單']);
  });

  it('每步的提示框至多一個：擋下一步的原因與其他提示合併', () => {
    const parties = renderStep('parties', DRAFT, undefined, '請先完成欄位：委託期間迄日');
    expect(alertCount(parties)).toBe(1);
    expect(parties).toContain('請先完成欄位：委託期間迄日');
    expect(parties).toContain(MANDATOR_CONTACT_STATUS.emptyHint);
    const content = renderStep('content', DRAFT, undefined, '請先完成欄位：報酬給付週期');
    expect(alertCount(content)).toBe(1);
    expect(content).toContain('現況確認書還有未完成的項目');
    expect(content).toContain('請先完成欄位：報酬給付週期');
    expect(alertCount(renderStep('parties', { ...DRAFT, mandatorContact: NOTICE_FIELDS.mandatorContact }))).toBe(0);
  });

  it('常駐說明改成欄位提示，含法律效果的說明原文保留', () => {
    const html = render(DRAFT);
    expect(html).toContain('固定七項，每份契約都有，不能取消。');
    expect(html).toContain('選配七項，勾選的才列入契約。');
    expect(html).toContain('契約條文會印出這三項');
    expect(html).toContain('沒有勾選的項目，條文印「不同意」。兩項都不預先勾選。');
    expect(html).toContain('交付滿三個曆日後才能線上送簽');
    expect(html).toContain('委託範圍由這裡的勾選推導');
    // 事實句照原文放回：平台帶入（欄位提示）、清單來源與快照（清單之後）、現況確認書的規則（原位）
    expect(html).toContain('這一欄由平台依登錄資料與已核對的所有權部帶入，不能在這裡改。');
    expect(html).toContain('這份清單由委託人的申請帶入，擬約時不能增加或減少租賃單位。名稱與地址是帶入當下的快照。');
    expect(html).toContain('逐項選擇現況。選了有瑕疵的項目，必須在備註說明。送簽前十二項都必須填完。');
    // 介面說明已刪
    expect(html).not.toContain('這幾項必須明選');
    expect(html).not.toContain('範圍依「委託管理項目」推導');
  });

  it('欄位單欄：只有起迄日、報酬約定與金額、給付週期與給付日各占半排', () => {
    const html = render(DRAFT);
    expect((html.match(/ant-col-md-12/g) ?? []).length).toBe(6);
    expect(html).not.toMatch(/ant-col-md-8/);
  });
});

describe('雙方卡片的小標題與受託人的提示', () => {
  it('三組都有看得到的小標題，標題層級一致（h2）', () => {
    const html = renderStep('parties', DRAFT);
    for (const title of ['當事人', '受託人與管理人員', '委託人填寫的資料']) {
      expect(html).toMatch(new RegExp(`<h2[^>]*>${title}</h2>`));
    }
    expect(html).not.toMatch(/<h[34]/);
    expect(renderStep('content', DRAFT)).not.toMatch(/<h[34]/);
  });

  it('受託人是執業主體：「由下方選定的當事人簽署人帶入」搬到欄位的提示，不在指派區上方另寫一行', () => {
    const html = renderStep('parties', DRAFT, ['party_a', 'party_b']);
    expect(html).toContain('受託人是執業主體，姓名與 Email 由下方選定的當事人簽署人帶入。');
    expect(renderStep('parties', DRAFT, ['party_a'])).not.toContain('由下方選定的當事人簽署人帶入');
  });
});

describe('第 2 步的執業人員指派區（委託管理版）', () => {
  const INTRO = '依簽署序列，這份合約需要執業人員簽章。人選來自自家組織在平台登錄的人員，只列目前可簽章的人。';

  it('「這份合約需要執業人員簽章」原文在「執業人員」欄位的提示，欄位單欄', () => {
    const slot = createElement(PractitionerAssignmentPanel, {
      contractType: 'management',
      options: {
        available: true,
        registryKind: 'live',
        seats: [{ ruleId: 'seat-1', label: '執業人員（租賃住宅管理人員）', partyRole: 'party_b', licenseKind: 'management', entities: [] }],
      },
      assignments: [],
      onChange: () => undefined,
      onPartySigner: () => undefined,
      compact: true,
    });
    const Wrapper = () => {
      const [form] = Form.useForm();
      return createElement(managementWizardUi.PartiesStep, {
        form,
        contractId: 'C1',
        fields: DRAFT,
        labels: partyLabels('management'),
        lockedPartyRoles: ['party_a'],
        practitionerSlot: slot,
        onFieldsChange: () => undefined,
        onDirty: () => undefined,
        mandateItems: [],
      });
    };
    const html = renderToStaticMarkup(createElement(Wrapper));
    expect(html).toContain(INTRO);
    expect(html).not.toMatch(/ant-col-12/);
  });
});
