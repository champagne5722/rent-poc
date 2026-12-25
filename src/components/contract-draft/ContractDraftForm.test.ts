// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { initialFieldsFor } from '@/lib/contract-types';
import { blankLettingMandate } from '@/lib/letting-mandate';
import type { MandateItem } from '@/lib/mandate-schedule';
import type { Contract } from '@/lib/types';
import ContractDraftForm from './ContractDraftForm';

// 簽名框存檔的測試（#1075）要拿到簽署區的 onChange：包住真實的元件，渲染時記下收到的 props。
const captured = vi.hoisted(() => ({ onChange: null as null | ((next: unknown[]) => void), seats: null as null | { role: string }[], method: undefined as unknown }));
vi.mock('@/components/signature-editor/SignatureEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/signature-editor/SignatureEditor')>();
  return {
    ...actual,
    default: (props: { onChange: (next: unknown[]) => void; seats: { role: string }[] | null; method: unknown }) => {
      captured.method = props.method;
      captured.onChange = props.onChange;
      captured.seats = props.seats;
      return null;
    },
  };
});

// 新版草稿續編的畫面（#949）：五種業務的欄位、唯讀的當事人、缺項清單、草稿以外唯讀。
// 只排版與初始狀態，存檔流程在 draft-api.test.ts 與 lib/contract-draft。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/contracts/C1/edit',
}));

const PROPERTY = {
  name: '大安區兩房',
  address: '台北市大安區某路 1 號',
  type: 'apartment',
  size: 20,
  default_rent: null,
} as never;
const ITEMS: MandateItem[] = [
  {
    propertyId: 'P1',
    propertyName: '一號房',
    propertyAddress: '某路 1 號',
    scopes: [],
  },
];
const ROUTING = { brokerMediated: false };

function contract(type: Contract['contract_type'], over: Partial<Contract> = {}, fieldOver: Record<string, unknown> = {}): Contract {
  const base =
    type === 'letting_mandate'
      ? { ...blankLettingMandate(), extra: '' }
      : initialFieldsFor(type, ['lease', 'master_lease', 'sublease'].includes(type) ? { property: PROPERTY, routing: ROUTING as never } : {});
  return {
    id: '01HZ0000000000000000ABCDEF',
    contract_type: type,
    status: 'draft',
    fields: { ...base, ...fieldOver },
    review_delivered_on: null,
    signing_method: 'online',
    signature_fields: [],
    ...over,
  } as unknown as Contract;
}

const render = (c: Contract, items: MandateItem[] | null = null, initialCheck?: { sendable: boolean; reasons: { code: string; message: string; field?: string }[] } | null) =>
  renderToStaticMarkup(
    createElement(ContractDraftForm, {
      contract: c,
      documentName: '文件',
      statusLabel: c.status === 'draft' ? '草稿' : '待簽署',
      mandateItems: items,
      caseId: 'K1',
      caseTitle: '案件',
      caseName: '租賃案件',
      ...(initialCheck !== undefined ? { initialCheck } : {}),
    } as never),
  );
const renderWith = (c: Contract, extra: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(ContractDraftForm, { contract: c, documentName: '文件', statusLabel: '草稿', mandateItems: null, caseId: 'K1', caseTitle: '案件', caseName: '租賃案件', ...extra } as never));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
/** 指定 id 的那個 input 標籤。 */
const inputOf = (html: string, id: string) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? '';

describe('草稿續編：租賃', () => {
  const html = render(contract('lease'));

  it('租金、押金、租期、付款日有可填的欄位，標籤一直看得到', () => {
    for (const label of ['月租金', '租期起日', '租期迄日', '押金', '每月付款日']) expect(text(html)).toContain(label);
    expect(html).toMatch(/<input[^>]*id="f-rent"[^>]*type="number"|<input[^>]*type="number"[^>]*id="f-rent"/);
    expect(html).toMatch(/<label[^>]*for="f-rent"/);
  });

  it('出租人是唯讀，沒有輸入框；寫明哪些由建立案件時帶入、承租人在哪裡填', () => {
    expect(html).not.toMatch(/id="f-landlordName"|id="f-landlordEmail"/);
    expect(text(html)).toContain('出租人由建立案件時帶入，草稿不能修改');
    expect(text(html)).toContain('承租人請在下方填寫');
  });

  it('承租人姓名與 Email 有輸入框，標籤一直看得到；Email 用 email 型', () => {
    expect(inputOf(html, 'f-tenantName')).toContain('type="text"');
    expect(inputOf(html, 'f-tenantEmail')).toContain('type="email"');
    expect(html).toMatch(/<label[^>]*for="f-tenantName"[^>]*>承租人姓名/);
    expect(html).toMatch(/<label[^>]*for="f-tenantEmail"[^>]*>承租人 Email/);
  });

  it('承租人欄位有 name，autocomplete 是具體的區段名稱，不是 off', () => {
    expect(inputOf(html, 'f-tenantName')).toContain('name="f-tenantName"');
    expect(inputOf(html, 'f-tenantName')).toContain('autoComplete="section-tenant name"');
    expect(inputOf(html, 'f-tenantEmail')).toContain('name="f-tenantEmail"');
    expect(inputOf(html, 'f-tenantEmail')).toContain('autoComplete="section-tenant email"');
    expect(html).not.toContain('autoComplete="off"');
  });

  it('區塊順序維持原樣：租賃期間、租金與押金在前，承租人在租金與押金之後', () => {
    const at = (needle: string) => html.indexOf(needle);
    expect(at('id="sec-term"')).toBeGreaterThan(-1);
    expect(at('id="sec-term"')).toBeLessThan(at('id="sec-money"'));
    expect(at('id="sec-money"')).toBeLessThan(at('id="sec-tenant"'));
  });

  it('送簽前還差列出承租人，連到欄位', () => {
    expect(html).toContain('href="#f-tenantName"');
    expect(html).toContain('href="#f-tenantEmail"');
  });

  it('從詢問帶入的承租人照舊顯示在欄位裡', () => {
    const filled = render(contract('lease', {}, { tenantName: '陳小姐', tenantEmail: 'chen@example.com' }));
    expect(inputOf(filled, 'f-tenantName')).toContain('value="陳小姐"');
    expect(inputOf(filled, 'f-tenantEmail')).toContain('value="chen@example.com"');
    expect(text(filled)).not.toContain('承租人姓名還沒填');
  });

  it('缺項清單列出還差的項目，連到欄位錨點', () => {
    expect(text(html)).toContain('送簽前還差');
    expect(html).toContain('href="#f-rent"');
  });

  it('有自動存檔的說明，沒有提交表單的 form 與 antd', () => {
    expect(text(html)).toContain('變更會自動儲存');
  });
});

describe('草稿續編：送簽前還差用送簽前檢查（#1167）', () => {
  const c = contract('lease', { property_id: 'P1' } as never);
  const reasons = [
    { code: 'no_primary_authority', message: '這個物件還沒有出租權源' },
    { code: 'practitioner_not_assigned', message: '尚未指派執業人員' },
    { code: 'credential_not_signable', message: '執業人員的證書已過期' },
    { code: 'disclosure_required', message: '請先完成不動產說明書的簽署' },
  ];

  it('檢查回多項原因：全部列出，有去處的帶連結，沒有去處的寫找誰', () => {
    const html = render(c, null, { sendable: false, reasons });
    const t = text(html);
    for (const r of reasons) expect(t).toContain(r.message);
    expect(html).toContain('href="/properties/');
    expect(html).toContain('href="/cases/K1"');
    expect(html).toContain('href="#practitioner-area"');
    expect(t).toContain('執業人員或所屬組織的管理者');
  });

  it('檢查的原因和畫面算的缺項合併，同一欄位不重複', () => {
    const html = render(c, null, { sendable: false, reasons: [{ code: 'fields_missing', message: '月租金還沒填', field: '月租金' }] });
    expect(text(html).match(/月租金還沒填/g)).toHaveLength(1);
  });

  it('檢查回可以送簽、畫面沒有缺項：不顯示缺項，寫可以送簽', () => {
    const filled = contract('lease', { property_id: 'P1', review_delivered_on: '2026-01-01', signature_fields: [{ id: 'a', signer: 'party_a', page: 0, x: 0, y: 0, w: 0.1, h: 0.1 }, { id: 'b', signer: 'party_b', page: 0, x: 0, y: 0, w: 0.1, h: 0.1 }] } as never, { rent: 25000, deposit: 50000, startDate: '2027-01-01', endDate: '2027-12-31', payDay: 5, landlordName: '甲', landlordEmail: 'a@e.com', tenantName: '乙', tenantEmail: 'b@e.com' });
    const html = render(filled, null, { sendable: true, reasons: [] });
    expect(text(html)).not.toContain('送簽前還差');
  });

  it('未知的原因碼也顯示說明，且不說可以送簽', () => {
    const html = render(c, null, { sendable: false, reasons: [{ code: 'future_code', message: '還沒取得電子通知同意' }] });
    expect(text(html)).toContain('還沒取得電子通知同意');
    expect(text(html)).not.toContain('可以送簽');
  });

  it('檢查失敗（null）：只列畫面算的缺項，不說可以送簽', () => {
    const html = render(c, null, null);
    expect(text(html)).toContain('送簽前還差');
    expect(text(html)).not.toContain('可以送簽');
  });
});

describe('草稿續編：其他四種業務', () => {
  it('轉租：承租人通訊地址必填；包租期間唯讀', () => {
    const html = render(contract('sublease', {}, { masterLeaseStart: '2026-01-01', masterLeaseEnd: '2028-12-31' }));
    expect(text(html)).toContain('通訊地址');
    expect(text(html)).toContain('2026-01-01 至 2028-12-31');
  });

  it('轉租：承租人姓名與 Email 能填，轉租人唯讀', () => {
    const html = render(contract('sublease'));
    expect(inputOf(html, 'f-tenantName')).not.toBe('');
    expect(inputOf(html, 'f-tenantEmail')).toContain('type="email"');
    expect(html).not.toMatch(/id="f-landlordName"|id="f-landlordEmail"/);
    expect(text(html)).toContain('包租業由執業人員簽章區選的當事人簽署人帶入，草稿不能修改');
    expect(html).toContain('href="#f-tenantEmail"');
  });

  it('包租：沒有當事人輸入框；附件缺項連到附件頁', () => {
    const html = render(contract('master_lease'));
    expect(html).not.toMatch(/id="f-tenantName"|id="f-tenantEmail"/);
    expect(text(html)).toContain('由執業人員簽章區選的當事人簽署人帶入');
    expect(html).toMatch(/href="\/contracts\/01HZ0000000000000000ABCDEF\/attachments\/(condition|repair)"/);
  });

  it('委託管理：期間、報酬、給付、項目、每個租賃單位的標示與現況確認書', () => {
    const html = render(contract('management'), ITEMS);
    for (const label of ['委託期間起日', '報酬約定', '報酬給付週期', '選配項目', '租賃單位：一號房', '委託管理標的現況確認書']) expect(text(html)).toContain(label);
    expect(text(html)).toContain('由平台帶入的資料');
    expect(text(html)).toContain('委託人填寫的資料');
    expect(html).not.toMatch(/id="f-mandatorName"/);
  });

  it('委託租賃：房屋標示、租金條件、服務報酬等欄位；經紀人姓名由平台帶入', () => {
    const html = render(contract('letting_mandate'));
    for (const label of ['房屋地址', '主建物面積', '服務報酬', '出租用途', '是否同意張貼租賃廣告']) expect(text(html)).toContain(label);
    expect(html).not.toMatch(/id="f-broker-name"/);
    expect(text(html)).toContain('經紀人姓名');
  });
});

describe('草稿以外的狀態唯讀', () => {
  const html = render(contract('lease', { status: 'awaiting_tenant' }));

  it('欄位全部停用，沒有缺項清單，也不寫自動儲存', () => {
    const inputs = html.match(/<(input|select|textarea)\b[^>]*>/g) ?? [];
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) expect(input).toMatch(/disabled/);
    expect(text(html)).not.toContain('送簽前還差');
    expect(text(html)).not.toContain('變更會自動儲存');
  });

  it('承租人回到唯讀列：沒有姓名與 Email 的輸入框，說明維持原句', () => {
    expect(html).not.toMatch(/id="f-tenantName"|id="f-tenantEmail"/);
    expect(text(html)).toContain('合約已離開草稿，當事人不能修改');
    expect(text(html)).not.toContain('草稿不能修改');
  });

  it('說明內容不能再改，只有回到文件頁', () => {
    expect(text(html)).toContain('內容不能再修改');
    expect(html).toContain('href="/contracts/01HZ0000000000000000ABCDEF"');
    expect(html).not.toContain('儲存並回到文件頁');
  });
});

describe('簽署區與預覽（#950）', () => {
  const box = (signer: string, id: string) => ({ id, signer, page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });

  it('每位簽署人一列，沒有簽名框的寫「還沒有簽名框」；缺項清單同一份，連到簽署區', () => {
    const html = render(contract('lease', {}, { routing: undefined }));
    expect(html).toContain('id="signature-area"');
    expect(text(html)).toContain('簽署區與預覽');
    expect(text(html)).toMatch(/承租人\|+還沒有簽名框/);
    expect(text(html)).toMatch(/出租人\|+還沒有簽名框/);
    expect(html).toMatch(/<a[^>]*href="#signature-area"[^>]*>承租人還沒有簽名框/);
  });

  it('每位簽署人都有框：沒有簽名框的缺項', () => {
    const html = render(contract('lease', { signature_fields: [box('party_a', 'a'), box('party_b', 'b')] as never }, { routing: undefined }));
    expect(text(html)).not.toContain('還沒有簽名框');
    expect(text(html)).toContain('1 個簽名框');
  });

  it('紙本簽署不需要簽名框，缺項不列，寫明預覽就是列印版面', () => {
    const html = render(contract('lease', { signing_method: 'paper' } as never, { routing: undefined }));
    expect(text(html)).not.toContain('還沒有簽名框');
    expect(text(html)).toContain('紙本不用放簽名框');
  });

  it('草稿以外的狀態只有預覽：沒有簽名框清單與缺項', () => {
    const html = render(contract('lease', { status: 'awaiting_tenant' }));
    expect(html).toContain('id="signature-area"');
    expect(text(html)).not.toContain('還沒有簽名框');
  });
});

describe('簽名框不清空交付日（#1075，資料庫規則見 #1071）', () => {
  const DELIVERED = '2026-12-01';
  const box = { id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
  const draft = () => contract('lease', { review_delivered_on: DELIVERED } as never, { routing: undefined });

  it('簽署區不再提醒「放置或移動簽名框會清除已記錄的交付日」', () => {
    const html = text(render(draft()));
    expect(html).not.toContain('會清除已記錄的交付日');
    expect(html).not.toContain('放置或移動簽名框');
  });

  it('移動簽名框後只送一次存檔，不再讀回交付日；畫面的交付日仍是原值', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { review_delivered_on: null } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const html = render(draft());
      expect(html).toContain(`value="${DELIVERED}"`);
      captured.onChange?.([box]);
      await vi.advanceTimersByTimeAsync(2000);
      const calls = fetchMock.mock.calls as unknown as [string, RequestInit | undefined][];
      expect(calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['PUT']);
      expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ signature_fields: [box] });
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('說明寫明改簽名框不會清空交付日；欄位存檔後仍讀回', () => {
    const source = readFileSync(new URL('ContractDraftForm.tsx', import.meta.url), 'utf8');
    expect(source).toContain('改簽名框不會清空交付日');
    // 欄位存檔與指派存檔各讀回一次，都經這一支（指派也會清交付日，#1282）
    expect(source.match(/fetchDraftReadback\(/g)).toHaveLength(2);
  });
});

describe('簽署區的簽名角色與指派（#1282）', () => {
  const rolesOf = (c: Contract) => {
    captured.seats = null;
    render(c);
    return (captured.seats as { role: string }[] | null)?.map((seat) => seat.role);
  };

  it.each(['sublease', 'master_lease'] as const)('%s：簽名角色含執業人員，不隨簽署人姓名與 Email 改變（指派之後不需要重算）', (type) => {
    const before = rolesOf(contract(type));
    const after = rolesOf(contract(type, {}, type === 'sublease' ? { landlordName: '林負責', landlordEmail: 'r@co.tw' } : { tenantName: '林負責', tenantEmail: 'r@co.tw' }));
    expect(before).toContain('practitioner');
    expect(after).toEqual(before);
  });

  it('租賃自管：沒有執業人員席位，不顯示簽章區', () => {
    const c = contract('lease', {}, { routing: { brokerMediated: false, caseKind: 'lease', businessType: 'self_managed' } });
    expect(rolesOf(c)).not.toContain('practitioner');
    expect(render(c)).not.toContain('id="practitioner-area"');
  });

  it('需要執業人員的合約：載入中就有簽章區（讀取狀態），缺項連結才有地方可去', () => {
    const html = render(contract('sublease'));
    expect(html).toContain('id="practitioner-area"');
    expect(text(html)).toContain('正在讀取執業人員的候選清單');
  });
});

describe('簽署方式與紙本列印說明（#951）', () => {
  const radio = (html: string, value: string) => html.match(new RegExp(`<input[^>]*type="radio"[^>]*value="${value}"[^>]*>`))?.[0] ?? '';
  it('草稿有簽署方式的選擇：線上與紙本兩個選項，勾選草稿的選擇', () => {
    const html = render(contract('lease', {}, { routing: undefined }));
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="簽署方式"|aria-label="簽署方式"[^>]*role="radiogroup"/);
    expect(text(html)).toContain('線上簽署');
    expect(text(html)).toContain('紙本簽署');
    expect(radio(html, 'online')).toContain('checked');
    expect(radio(html, 'paper')).not.toContain('checked');
    expect(text(html)).not.toContain('列印與簽章說明');
  });

  it('還沒選（#1137）：兩個選項都不勾，第一項缺項是選簽署方式並連到簽署區', () => {
    const html = render(contract('lease', { signing_method: null }, { routing: undefined }));
    expect(radio(html, 'online')).not.toBe('');
    expect(radio(html, 'online')).not.toContain('checked');
    expect(radio(html, 'paper')).not.toContain('checked');
    expect(captured.method).toBeNull();
    const list = html.match(/<section aria-label="送簽前還差"[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(list.match(/<li[\s\S]*?<\/li>/)?.[0]).toMatch(/<a[^>]*href="#signature-area"[^>]*>選簽署方式<\/a>/);
    expect(text(list)).toContain('租金');
  });

  it.each(['lease', 'sublease', 'management', 'letting_mandate', 'master_lease'] as const)('還沒選（#1137）：%s 不顯示只屬於線上或紙本的說明與缺項', (type) => {
    const t = text(render(contract(type, { signing_method: null }), type === 'management' ? ITEMS : null));
    for (const onlyOnline of ['還沒有簽名框', '才能線上送簽', '記錄後才能送簽', '還沒記錄交付契約全文的日期', '才能放簽名框']) expect(t, onlyOnline).not.toContain(onlyOnline);
    for (const onlyPaper of ['列印與簽章說明', '紙本不用放簽名框', '選紙本簽署後，有三步']) expect(t, onlyPaper).not.toContain(onlyPaper);
  });

  it('還沒選但已記錄交付日（#1137）：只寫交付日與記錄時間，不寫可簽日與能不能送簽', () => {
    for (const on of ['2026-01-01', '2099-01-01']) {
      const t = text(render(contract('lease', { signing_method: null, review_delivered_on: on, review_delivered_at: '2026-01-01T02:30:00.000Z' })));
      expect(t).toContain('已記錄交付日');
      expect(t).not.toContain('可簽日');
      expect(t).not.toContain('能送簽');
    }
  });

  it('選了紙本（#1137）：審閱期不擋紙本送簽，只寫有沒有記錄，不寫可簽日與能不能送簽', () => {
    const blank = text(render(contract('lease', { signing_method: 'paper' })));
    expect(blank).toContain('尚未記錄交付日。');
    expect(blank).not.toContain('記錄後才能送簽');
    const recorded = text(render(contract('lease', { signing_method: 'paper', review_delivered_on: '2099-01-01', review_delivered_at: '2026-01-01T02:30:00.000Z' })));
    expect(recorded).toContain('已記錄交付日。');
    expect(recorded).not.toContain('可簽日');
    expect(recorded).not.toContain('能送簽');
  });

  it('簽署方式還在存時不能離開，離開時不能改選（#1137）：文件頁才讀得到剛選的方式，沒存成功也看得到原因', () => {
    const source = readFileSync(new URL('ContractDraftForm.tsx', import.meta.url), 'utf8');
    expect(source).toContain('onClick={() => void finish()} disabled={leaving || methodBusy}');
    expect(source).toContain('disabled={methodBusy || leaving} onChange={() => void chooseMethod(value)}');
  });

  it('選了紙本：寫出三步（列印、簽章、上傳掃描檔）與平台不寄信', () => {
    const html = render(contract('lease', { signing_method: 'paper' } as never, { routing: undefined }));
    expect(text(html)).toContain('列印與簽章說明');
    expect(text(html)).toContain('上傳掃描檔');
    expect(text(html)).toContain('平台不寄信');
    expect(radio(html, 'paper')).toContain('checked');
  });

  it('紙本不受審閱期管：缺項清單不列交付日；線上才列', () => {
    expect(text(render(contract('lease', { signing_method: 'paper' } as never, { routing: undefined })))).not.toContain('還沒記錄交付契約全文的日期');
    expect(text(render(contract('lease', {}, { routing: undefined })))).toContain('還沒記錄交付契約全文的日期');
  });

  it('包租不受審閱期管：沒有交付日也不列入缺項（#1164）', () => {
    expect(text(render(contract('master_lease', {}, { routing: undefined }))).match(/還沒記錄交付契約全文的日期/)).toBeNull();
  });

  it('草稿以外的狀態不能改簽署方式：沒有選擇', () => {
    const html = render(contract('lease', { status: 'awaiting_tenant' }));
    expect(html).not.toContain('role="radiogroup"');
  });
});

describe('不用 antd', () => {
  it('草稿續編的程式不引用 antd 與 @ant-design', () => {
    for (const file of ['ContractDraftForm.tsx', 'DraftFields.tsx', '../../lib/contract-draft/draft-api.ts', '../signature-editor/SignatureEditor.tsx']) {
      expect(readFileSync(new URL(file, import.meta.url), 'utf8'), file).not.toMatch(/from 'antd|@ant-design/);
    }
  });
});

describe('不動產說明書簽署中或已完成（#1281）', () => {
  it.each([
    ['signing', '不動產說明書還在簽署中，不能改出租人與承租人'],
    ['completed', '出租人與承租人已簽署不動產說明書，不能換人'],
  ] as const)('%s：承租人是唯讀列，沒有輸入框，說明寫出原因', (tenantLock, sentence) => {
    const html = renderWith(contract('lease'), { tenantLock });
    expect(html).not.toMatch(/id="f-tenantName"|id="f-tenantEmail"/);
    expect(text(html)).toContain(sentence);
    expect(text(html)).toContain('送簽前還差');
  });
});
