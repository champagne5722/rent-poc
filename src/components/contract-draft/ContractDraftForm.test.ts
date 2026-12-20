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
const captured = vi.hoisted(() => ({ onChange: null as null | ((next: unknown[]) => void) }));
vi.mock('./SignatureArea', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./SignatureArea')>();
  return {
    ...actual,
    default: (props: { onChange: (next: unknown[]) => void }) => {
      captured.onChange = props.onChange;
      return null;
    },
  };
});

// 新版草稿續編的畫面（#949）：五種業務的欄位、唯讀的當事人、缺項清單、草稿以外唯讀。
// 版型是步驟引導（一次一項，右欄是項目清單）：每個測試渲染要看的那一項。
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
    signature_fields: [],
    ...over,
  } as unknown as Contract;
}

/** 渲染某一項（項目的 key，見 lib/contract-draft/spec 的 buildDraftSteps）。沒給是第一項：當事人與標的。 */
const render = (c: Contract, items: MandateItem[] | null = null, step?: string) =>
  renderToStaticMarkup(
    createElement(ContractDraftForm, {
      contract: c,
      documentName: '文件',
      statusLabel: c.status === 'draft' ? '草稿' : '待簽署',
      mandateItems: items,
      caseId: 'K1',
      caseTitle: '案件',
      now: '2026-12-20T02:00:00.000Z',
      initialStep: step,
    }),
  );
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
/** 右欄清單裡某一項的那一列（按鈕）的文字。 */
const rowOf = (html: string, title: string) => text(html.match(new RegExp(`<button[^>]*data-slot="item"[^>]*>(?:(?!</button>).)*${title}(?:(?!</button>).)*</button>`))?.[0] ?? '');

describe('草稿續編：租賃', () => {
  const html = render(contract('lease'));

  it('租金、押金、租期、付款日有可填的欄位，標籤一直看得到', () => {
    const money = render(contract('lease'), null, 'money');
    for (const label of ['月租金', '押金', '每月付款日']) expect(text(money)).toContain(label);
    for (const label of ['租期起日', '租期迄日']) expect(text(render(contract('lease'), null, 'term'))).toContain(label);
    expect(money).toMatch(/<input[^>]*id="f-rent"[^>]*type="number"|<input[^>]*type="number"[^>]*id="f-rent"/);
    expect(money).toMatch(/<label[^>]*for="f-rent"/);
  });

  it('當事人是唯讀，沒有輸入框；寫明由建立案件時帶入', () => {
    for (const step of ['parties', 'term', 'money', 'extra', 'review', 'signature', 'confirm']) expect(render(contract('lease'), null, step)).not.toMatch(/id="f-landlordName"|id="f-tenantName"/);
    expect(text(html)).toContain('當事人由建立案件時帶入，草稿不能修改');
    expect(text(html)).toContain('租賃標的');
  });

  it('缺項：右欄每一項寫缺幾項，最後一項列出還差的項目與去處', () => {
    expect(text(html)).toMatch(/還缺 \d+ 項/);
    expect(rowOf(html, '租金與押金')).toContain('缺 1 項');
    expect(rowOf(html, '確認送簽')).toContain('補齊後才能送簽');
    const confirm = text(render(contract('lease'), null, 'confirm'));
    expect(confirm).toContain('送簽前還差');
    expect(confirm).toContain('租金還沒填');
    expect(confirm).toContain('前往租金與押金');
  });

  it('有自動存檔的說明，沒有提交表單的 form 與 antd', () => {
    expect(text(html)).toContain('變更會自動儲存');
    expect(html).not.toContain('<form');
  });
});

describe('步驟引導：一次一項，右欄是項目清單', () => {
  const html = render(contract('lease'), null, 'money');

  it('中間只有這一項：第幾項、標題、一句話說明，沒有別項的欄位', () => {
    expect(text(html)).toMatch(/第 \d+ 項，共 \d+ 項/);
    expect(html).toMatch(/<h1[^>]*>租金與押金<\/h1>/);
    expect(text(html)).toContain('填每個月收多少租金、押金收多少、每個月幾號付。');
    expect(html).toContain('id="f-rent"');
    expect(html).not.toContain('id="f-startDate"');
    expect(html).not.toContain('id="f-extra"');
  });

  it('每個欄位有一行怎麼填的說明，和欄位用 aria-describedby 連起來', () => {
    expect(html).toMatch(/<input[^>]*id="f-rent"[^>]*aria-describedby="f-rent-hint"|<input[^>]*aria-describedby="f-rent-hint"[^>]*id="f-rent"/);
    expect(text(html)).toContain('每個月收的租金，填新臺幣金額，不加逗號，例如 28000。');
  });

  it('下面是上一項與下一項，下一項寫出名稱', () => {
    expect(text(html)).toContain('上一項');
    expect(text(html)).toContain('下一項：其他約定');
    expect(text(render(contract('lease')))).not.toContain('上一項');
    expect(text(render(contract('lease'), null, 'confirm'))).not.toContain('下一項');
  });

  it('右欄列出全部項目，目前這一項有標記，每一項都能點', () => {
    for (const title of ['當事人與標的', '租賃期間', '租金與押金', '其他約定', '審閱期', '簽署方式與簽名框', '確認送簽']) expect(rowOf(html, title)).toContain(title);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*aria-current="step"[^>]*>(?:(?!<\/button>).)*租金與押金/);
    expect(html).not.toMatch(/<button[^>]*data-slot="item"[^>]*disabled/);
    expect(rowOf(html, '其他約定')).toContain('選填');
    const named = render(contract('lease', {}, { landlordName: '林屋主', landlordEmail: 'a@example.com', tenantName: '王小明', tenantEmail: 'b@example.com', rent: 28000 }), null, 'money');
    expect(rowOf(named, '當事人與標的')).toContain('已帶入');
    expect(rowOf(named, '租金與押金')).toContain('已填');
    expect(text(named)).toContain('NT$ 28,000');
  });

  it('右欄下面是這份合約的摘要', () => {
    expect(text(html)).toContain('這份合約');
    expect(text(html)).toContain('大安區兩房');
    expect(text(html)).toContain('線上簽署');
  });

  it('缺的欄位剛打開時不報錯', () => {
    expect(text(html)).not.toContain('月租金還沒填');
  });

  it('最後一項的送簽按鈕在補齊前停用，並指到還差的項目', () => {
    const confirm = render(contract('lease'), null, 'confirm');
    expect(confirm).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="confirm-blockers"[^>]*>送簽<\/button>|<button[^>]*aria-describedby="confirm-blockers"[^>]*disabled=""[^>]*>送簽<\/button>/);
  });
});

describe('草稿續編：其他四種業務', () => {
  it('轉租：承租人通訊地址必填；包租期間唯讀', () => {
    const c = contract('sublease', {}, { masterLeaseStart: '2026-01-01', masterLeaseEnd: '2028-12-31' });
    expect(text(render(c, null, 'subtenant'))).toContain('通訊地址');
    expect(text(render(c))).toContain('2026-01-01 至 2028-12-31');
  });

  it('包租：沒有當事人輸入框；附件缺項連到附件頁', () => {
    const html = render(contract('master_lease'), null, 'annex');
    expect(html).toMatch(/href="\/contracts\/01HZ0000000000000000ABCDEF\/attachments\/(condition|repair)"/);
    expect(rowOf(html, '合約附件')).toMatch(/缺 \d+ 項/);
  });

  it('委託管理：期間、報酬、給付、項目、每個租賃單位的標示與現況確認書', () => {
    const c = contract('management');
    const all = ['parties', 'term', 'items', 'mandatary', 'units', 'status-annex', 'extra', 'review'].map((step) => text(render(c, ITEMS, step))).join('|');
    for (const label of ['委託期間起日', '報酬約定', '報酬給付週期', '選配項目', '租賃單位：一號房', '委託管理標的現況確認書']) expect(all).toContain(label);
    expect(all).toContain('由平台帶入的資料');
    expect(all).toContain('委託人填寫的資料');
    expect(render(c, ITEMS, 'term')).not.toMatch(/id="f-mandatorName"/);
  });

  it('委託租賃：房屋標示、租金條件、服務報酬等欄位；經紀人姓名由平台帶入', () => {
    const c = contract('letting_mandate');
    const all = ['parties', 'mandator', 'mandatary', 'property', 'use', 'term', 'fee'].map((step) => render(c, null, step));
    for (const label of ['房屋地址', '主建物面積', '服務報酬', '出租用途', '是否同意張貼租賃廣告']) expect(text(all.join('|'))).toContain(label);
    expect(all.join('|')).not.toMatch(/id="f-broker-name"/);
    expect(text(all[0])).toContain('經紀人姓名');
  });
});

describe('草稿以外的狀態唯讀', () => {
  const sent = contract('lease', { status: 'awaiting_tenant' });
  const html = render(sent);

  it('欄位全部停用，沒有缺項清單，也不寫自動儲存', () => {
    for (const step of ['term', 'money', 'extra', 'review']) {
      const inputs = render(sent, null, step).match(/<(input|select|textarea)\b[^>]*>/g) ?? [];
      expect(inputs.length, step).toBeGreaterThan(0);
      for (const input of inputs) expect(input).toMatch(/disabled/);
    }
    expect(text(html)).not.toContain('送簽前還差');
    expect(text(html)).not.toMatch(/還缺 \d+ 項/);
    expect(text(html)).not.toContain('變更會自動儲存');
    expect(text(html)).not.toContain('確認送簽');
  });

  it('說明內容不能再改，只有回到文件頁', () => {
    expect(text(html)).toContain('內容不能再修改');
    expect(html).toContain('href="/contracts/01HZ0000000000000000ABCDEF"');
    expect(html).not.toContain('儲存並回到文件頁');
  });
});

describe('簽署區與預覽（#950）', () => {
  const box = (signer: string, id: string) => ({ id, signer, page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });

  it('每位簽署人一列，沒有簽名框的寫「還沒有簽名框」；缺項同一份，歸在簽署方式與簽名框這一項', () => {
    const c = contract('lease', {}, { routing: undefined });
    const html = render(c, null, 'signature');
    expect(html).toContain('id="signature-area"');
    expect(text(html)).toContain('簽署方式與簽名框');
    expect(text(html)).toMatch(/承租人\|+還沒有簽名框/);
    expect(text(html)).toMatch(/出租人\|+還沒有簽名框/);
    expect(rowOf(html, '簽署方式與簽名框')).toContain('缺 2 項');
    const confirm = text(render(c, null, 'confirm'));
    expect(confirm).toContain('承租人還沒有簽名框');
    expect(confirm).toContain('前往簽署方式與簽名框');
  });

  it('每位簽署人都有框：沒有簽名框的缺項', () => {
    const html = render(contract('lease', { signature_fields: [box('party_a', 'a'), box('party_b', 'b')] as never }, { routing: undefined }), null, 'signature');
    expect(text(html)).not.toContain('還沒有簽名框');
    expect(text(html)).toContain('1 個簽名框');
    expect(rowOf(html, '簽署方式與簽名框')).toContain('已放簽名框');
  });

  it('紙本簽署不需要簽名框，缺項不列，寫明預覽就是列印版面', () => {
    const html = render(contract('lease', { signing_method: 'paper' } as never, { routing: undefined }), null, 'signature');
    expect(text(html)).not.toContain('還沒有簽名框');
    expect(text(html)).toContain('紙本不用放簽名框');
  });

  it('草稿以外的狀態只有預覽：沒有簽名框清單與缺項', () => {
    const html = render(contract('lease', { status: 'awaiting_tenant' }), null, 'signature');
    expect(html).toContain('id="signature-area"');
    expect(text(html)).not.toContain('還沒有簽名框');
  });

  it('簽署區在每一項都掛著（PDF 讀完才知道附件頁），不在那一項時藏起來', () => {
    expect(render(contract('lease'), null, 'money')).toMatch(/<section[^>]*id="signature-area"[^>]*hidden=""|<section[^>]*hidden=""[^>]*id="signature-area"/);
    expect(render(contract('lease'), null, 'signature')).not.toMatch(/<section[^>]*id="signature-area"[^>]*hidden=""|<section[^>]*hidden=""[^>]*id="signature-area"/);
  });
});

describe('簽名框不清空交付日（#1075，資料庫規則見 #1071）', () => {
  const DELIVERED = '2026-12-01';
  const box = { id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
  const draft = () => contract('lease', { review_delivered_on: DELIVERED } as never, { routing: undefined });

  it('簽署區不再提醒「放置或移動簽名框會清除已記錄的交付日」', () => {
    const html = text(render(draft(), null, 'signature'));
    expect(html).not.toContain('會清除已記錄的交付日');
    expect(html).not.toContain('放置或移動簽名框');
  });

  it('移動簽名框後只送一次存檔，不再讀回交付日；畫面的交付日仍是原值', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { review_delivered_on: null } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const html = render(draft(), null, 'review');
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
    expect(source.match(/fetchReviewDelivered\(/g)).toHaveLength(1);
  });
});

describe('簽署方式與紙本列印說明（#951）', () => {
  const radio = (html: string, value: string) => html.match(new RegExp(`<input[^>]*type="radio"[^>]*value="${value}"[^>]*>`))?.[0] ?? '';
  it('草稿有簽署方式的選擇：線上與紙本兩個選項，預設線上', () => {
    const html = render(contract('lease', {}, { routing: undefined }), null, 'signature');
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="簽署方式"|aria-label="簽署方式"[^>]*role="radiogroup"/);
    expect(text(html)).toContain('線上簽署');
    expect(text(html)).toContain('紙本簽署');
    expect(radio(html, 'online')).toContain('checked');
    expect(radio(html, 'paper')).not.toContain('checked');
    expect(text(html)).not.toContain('列印與簽章說明');
  });

  it('選了紙本：寫出三步（列印、簽章、上傳掃描檔）與平台不寄信', () => {
    const html = render(contract('lease', { signing_method: 'paper' } as never, { routing: undefined }), null, 'signature');
    expect(text(html)).toContain('列印與簽章說明');
    expect(text(html)).toContain('上傳掃描檔');
    expect(text(html)).toContain('平台不寄信');
    expect(radio(html, 'paper')).toContain('checked');
  });

  it('紙本不受審閱期管：缺項清單不列交付日；線上才列', () => {
    expect(text(render(contract('lease', { signing_method: 'paper' } as never, { routing: undefined }), null, 'confirm'))).not.toContain('還沒記錄交付契約全文的日期');
    expect(text(render(contract('lease', {}, { routing: undefined }), null, 'confirm'))).toContain('還沒記錄交付契約全文的日期');
  });

  it('草稿以外的狀態不能改簽署方式：沒有選擇', () => {
    const html = render(contract('lease', { status: 'awaiting_tenant' }), null, 'signature');
    expect(html).not.toContain('role="radiogroup"');
  });
});

describe('不用 antd', () => {
  it('草稿續編的程式不引用 antd 與 @ant-design', () => {
    for (const file of ['ContractDraftForm.tsx', 'DraftFields.tsx', 'DraftSteps.tsx', 'draft-api.ts', 'SignatureArea.tsx']) {
      expect(readFileSync(new URL(file, import.meta.url), 'utf8'), file).not.toMatch(/from 'antd|@ant-design/);
    }
  });
});
