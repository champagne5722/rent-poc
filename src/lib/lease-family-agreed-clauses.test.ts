import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MASTER_LEASE_TEMPLATE_V6, SUBLEASE_TEMPLATE_V5, bindTemplate } from './clause-library';
import { clauseNumeral } from './contract-clauses';
import { contractTypeDefinition } from './contract-types';
import { LEASE_FAMILY_FILLING_RULES, MASTER_LEASE_AGREED_DEVIATIONS, SUBLEASE_AGREED_DEVIATIONS } from './lease-family-deviations';
import { FILLED_LESSEE_CONTACT, FILLED_LESSOR_CONTACT, FILLED_MASTER_LEASE_CONTACTS, FILLED_SUBLEASE_CONTACTS } from './lease-party-contact/fixtures';
import { MASTER_LEASE_NOTICE_TERMS_PROFILE, SUBLEASE_NOTICE_TERMS_PROFILE } from './lease-notice/terms';
import { FAKE_ACCOUNT } from './lease-payment-terms/fixtures';
import { PAYMENT_TERM_LABELS as P } from './lease-payment-terms/terms';
import { FILLED_PREMISES_FIELDS as PREMISES, FILLED_PREMISES_MARK, FILLED_PREMISES_TERMS } from './lease-premises/fixtures';
import { PREMISES_TERM_LABELS as T } from './lease-premises/terms';
import { FILLED_MASTER_ANNEXES, FILLED_OPERATOR_REPAIR_ANNEX } from './master-lease-annex/filled.fixture';
import { buildMasterLeaseNoticeClauses, MASTER_LEASE_AGREED_POINTS } from './master-lease-clauses';
import { canonical, withDeviations } from './official-forms/verbatim-kit';
import { buildSubleaseNoticeClauses, SUBLEASE_RECORDED_POINTS } from './sublease-clauses';
import type { PremisesMark } from './premises-mark';
import type { LeaseNoticeTerms, LeasePaymentTerms, LeaseTermsFields, MasterLeaseContractFields, SubleaseContractFields } from './types';

// 包租契約書 v6 與轉租契約書 v5 由雙方選的條文（#1316）：照公告印勾選框，沒選的印空白、送簽前列為缺漏，選了照印。
// 租賃標的（包租第一條、轉租第二條，#1317）也在這裡：條文、公告對照、停車位金額與送簽前的缺漏。
// 公告原文直接讀 docs/research/asset-mgmt-platform/legal-sources 的轉錄檔；和公告不同的地方登記在 lease-family-deviations.ts。

const BASE: LeaseTermsFields = {
  landlordName: '甲方公司',
  landlordEmail: 'a@example.com',
  tenantName: '乙方公司',
  tenantEmail: 'b@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  rent: 30000,
  deposit: 60000,
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  payDay: null,
  extra: '',
};
const MASTER: MasterLeaseContractFields = { ...BASE, ...bindTemplate([], { template: MASTER_LEASE_TEMPLATE_V6, library: [] }) };
const SUBLEASE: SubleaseContractFields = { ...BASE, ...bindTemplate([], { template: SUBLEASE_TEMPLATE_V5, library: [] }) };

type Type = 'master_lease' | 'sublease';
type Patch = { payDay?: number | null; payment?: LeasePaymentTerms; terms?: LeaseNoticeTerms; extra?: Partial<MasterLeaseContractFields & SubleaseContractFields> };
const fieldsOf = (type: Type, { payDay = null, payment, terms, extra }: Patch = {}) => ({ ...(type === 'master_lease' ? MASTER : SUBLEASE), payDay, paymentTerms: payment, leaseTerms: terms, ...extra });
const bodyOf = (type: Type, point: number, patch?: Patch) => {
  const fields = fieldsOf(type, patch);
  const clauses = type === 'master_lease' ? buildMasterLeaseNoticeClauses(fields as MasterLeaseContractFields) : buildSubleaseNoticeClauses(fields as SubleaseContractFields);
  return clauses[point - 1].body;
};
const missingOf = (type: Type, patch?: Patch) => contractTypeDefinition(type).missingFieldsForSend(fieldsOf(type, patch) as never);

/** 公告原文某一點的本文：從這一點的標題到下一點的標題。頁碼單獨一行，去掉。 */
function officialBody(type: Type, point: number): string {
  const file = type === 'master_lease' ? 'master-lease-notice-text.md' : 'sublease-notice-text.md';
  const points = type === 'master_lease' ? MASTER_LEASE_AGREED_POINTS : SUBLEASE_RECORDED_POINTS;
  const text = readFileSync(`docs/research/asset-mgmt-platform/legal-sources/${file}`, 'utf8')
    .split('\n')
    .filter((line) => !/^\s*\d+\s*$/.test(line))
    .join('\n');
  const heading = (n: number) => `\n${clauseNumeral(n)}、${points[n - 1].title}\n`;
  const normalized = text.replace(/\n\s+/g, '\n');
  const start = normalized.indexOf(heading(point));
  // 最後一點的後面是「貳、不得約定（記載）事項」
  const end = normalized.indexOf(point < points.length ? heading(point + 1) : '\n貳、', start);
  if (start < 0 || end < 0) throw new Error(`${file} 找不到第 ${point} 點`);
  return normalized.slice(start + heading(point).length, end);
}

describe('空白草稿逐字對照公告', () => {
  it.each([
    ...[1, 3, 5, 6, 7, 9, 13, 20, 21, 23].map((point) => ['master_lease', point] as const),
    ...[2, 4, 6, 7, 10, 14, 21, 22, 24].map((point) => ['sublease', point] as const),
  ])('%s 第 %i 條和公告同一點逐字相同，差異都有登記', (type, point) => {
    const deviations = type === 'master_lease' ? MASTER_LEASE_AGREED_DEVIATIONS : SUBLEASE_AGREED_DEVIATIONS;
    const official = officialBody(type, point).replace(/\s/g, '').replace(/第([一二三四五六七八九十]+)點/g, '第$1條');
    const body = bodyOf(type, point, { extra: { rent: null, propertyAddress: '', landlordName: '', landlordEmail: '', tenantName: '', tenantEmail: '' } });
    expect(canonical(body)).toBe(withDeviations(official, `第${clauseNumeral(point)}點`, deviations));
    // 附屬設備的有無由設備清單決定，沒有設備時勾「無」；其他由雙方選的都不預先勾
    expect(body.replace('■無附屬設備', '□無附屬設備')).not.toContain('■');
  });

  it('每一筆差異都寫了理由', () => {
    const filling = (['master_lease', 'sublease'] as const).flatMap((type) => LEASE_FAMILY_FILLING_RULES[type]);
    for (const d of [...MASTER_LEASE_AGREED_DEVIATIONS, ...SUBLEASE_AGREED_DEVIATIONS, ...filling]) expect(d.reason.length).toBeGreaterThan(10);
  });
});

/** 主控做法留言的「由系統預設值印成約定的條款」表格，一列一筆。 */
interface Row {
  name: string;
  type: Type;
  point: number;
  /** 沒選時列出的缺漏。 */
  missing: string[];
  /** 沒選時印的空白勾選框。 */
  blank: string;
  /** 沒選時的前提：例如要先同意辦理公證才問公證費。 */
  given?: Patch;
  chosen: Patch;
  printed: string;
}
const M = MASTER_LEASE_NOTICE_TERMS_PROFILE.labels;
const S = SUBLEASE_NOTICE_TERMS_PROFILE.labels;
const feeRow = (type: Type, point: number, lessor: string, lessee: string): Row[] =>
  (
    [
      ['（二）水費：', 'waterFee'],
      ['（四）瓦斯費：', 'gasFee'],
      ['（五）網路費：', 'internetFee'],
    ] as const
  ).map(([title, key]) => ({
    name: `費用負擔 ${title}`,
    type,
    point,
    missing: [P[key]],
    blank: `${title}\n□由${lessor}負擔。\n□由${lessee}負擔。\n□其他：＿＿＿。`,
    chosen: { payment: { [key]: 'other', [`${key}OtherNote`]: '依帳單平均分攤' } },
    printed: `${title}\n□由${lessor}負擔。\n□由${lessee}負擔。\n■其他：依帳單平均分攤。`,
  }));
const notarizationRow = (type: Type, point: number, lessor: string, lessee: string): Row => ({
  name: '公證費與公證代辦費',
  type,
  point,
  given: { terms: { notarization: 'agreed' } },
  missing: [P.notarizationFee, P.notarizationFeePayer, P.notarizationAgentFee, P.notarizationAgentFeePayer],
  blank: `（一）公證費＿＿＿元整。\n□由${lessor}負擔。\n□由${lessee}負擔。\n□由租賃雙方平均負擔。\n□其他：＿＿＿。\n（二）公證代辦費＿＿＿元整。\n□由${lessor}負擔。\n□由${lessee}負擔。\n□由租賃雙方平均負擔。\n□其他：＿＿＿。`,
  chosen: { payment: { notarizationFee: 3000, notarizationFeePayer: 'split', notarizationAgentFee: 1200, notarizationAgentFeePayer: 'other', notarizationAgentFeePayerOtherNote: '先申請的一方負擔' } },
  printed: `（一）公證費3,000元整。\n□由${lessor}負擔。\n□由${lessee}負擔。\n■由租賃雙方平均負擔。\n□其他：＿＿＿。\n（二）公證代辦費1,200元整。\n□由${lessor}負擔。\n□由${lessee}負擔。\n□由租賃雙方平均負擔。\n■其他：先申請的一方負擔。`,
});
const commonRows = (type: Type, at: { rent: number; tax: number; end: number; notice: number; other: number }, labels: typeof M, emails: string, phones: string): Row[] => [
  {
    name: '租金支付方式',
    type,
    point: at.rent,
    missing: [P.rentPayment],
    blank: '租金支付方式：□現金繳付□轉帳繳付：金融機構：＿＿＿，戶名：＿＿＿，帳號：＿＿＿。□其他：＿＿＿。',
    chosen: { payment: { rentPayment: 'transfer', transferBank: '測試銀行', transferAccountName: '甲方公司', transferAccount: FAKE_ACCOUNT, transferAccountMasked: '****-****-6789' } },
    printed: `租金支付方式：□現金繳付■轉帳繳付：金融機構：測試銀行，戶名：甲方公司，帳號：${FAKE_ACCOUNT}。□其他：＿＿＿。`,
  },
  { name: '每月繳款日', type, point: at.rent, missing: [P.payDay], blank: '並於每□月□期＿＿＿日前支付', chosen: { payDay: 10 }, printed: '並於每■月□期10日前支付' },
  { name: '期限屆滿前得否終止', type, point: at.end, missing: [labels.earlyTermination], blank: '租賃雙方□得□不得', chosen: { terms: { earlyTermination: 'allowed' } }, printed: '租賃雙方■得□不得' },
  {
    name: '電子通知',
    type,
    point: at.notice,
    missing: [labels.electronicNotice],
    blank: '前項之通知得經租賃雙方約定以□電子郵件信箱：＿＿＿□手機簡訊□即時通訊軟體以文字顯示方式為之。',
    chosen: { terms: { electronicNotice: 'agreed', electronicNoticeWays: ['email', 'messaging'] } },
    printed: `前項之通知得經租賃雙方約定以■電子郵件信箱：${emails}□手機簡訊■即時通訊軟體：${phones}以文字顯示方式為之。`,
  },
  { name: '是否辦理公證', type, point: at.other, missing: [labels.notarization], blank: '本契約租賃雙方□同意□不同意辦理公證。', chosen: { terms: { notarization: 'not_agreed' } }, printed: '本契約租賃雙方□同意■不同意辦理公證。' },
  {
    name: '是否逕受強制執行',
    type,
    point: at.other,
    given: { terms: { notarization: 'agreed' } },
    missing: [labels.enforcement],
    blank: '租賃雙方□不同意；□同意公證書載明下列事項應逕受強制執行：\n□（一）',
    chosen: { terms: { enforcement: 'not_agreed' } },
    printed: '租賃雙方■不同意；□同意公證書載明下列事項應逕受強制執行：\n□（一）',
  },
];

const ROWS: Row[] = [
  ...commonRows('master_lease', { rent: 3, tax: 6, end: 13, notice: 20, other: 21 }, M, '出租人 a@example.com、包租業 b@example.com', '出租人 ＿＿＿、包租業 ＿＿＿'),
  ...commonRows('sublease', { rent: 4, tax: 7, end: 14, notice: 21, other: 22 }, S, '包租業 a@example.com、承租人 b@example.com', '包租業 ＿＿＿、承租人 ＿＿＿'),
  {
    name: '費用負擔（一）管理費',
    type: 'master_lease',
    point: 5,
    missing: [P.managementFee],
    blank: '（一）管理費：\n□由出租人負擔。\n□由包租業負擔。\n租賃住宅每月＿＿＿元整。\n停車位每月＿＿＿元整。\n□其他：＿＿＿。',
    chosen: { payment: { managementFee: 'party_b', managementFeeMonthly: 1500, parkingFeeMonthly: 800 } },
    printed: '（一）管理費：\n□由出租人負擔。\n■由包租業負擔。\n租賃住宅每月1,500元整。\n停車位每月800元整。\n□其他：＿＿＿。',
  },
  {
    name: '費用負擔（一）管理費',
    type: 'sublease',
    point: 6,
    missing: [P.managementFee],
    blank: '（一）管理費：\n□由包租業負擔。\n□由承租人負擔。\n租賃住宅每月＿＿＿元整。\n停車位每月＿＿＿元整。\n租賃期間因不可歸責於雙方當事人之事由，致本費用增加者，承租人就增加部分之金額，以負擔百分之十為限',
    chosen: { payment: { managementFee: 'party_a' } },
    printed: '（一）管理費：\n■由包租業負擔。\n□由承租人負擔。\n租賃住宅每月＿＿＿元整。',
  },
  ...feeRow('master_lease', 5, '出租人', '包租業'),
  ...feeRow('sublease', 6, '包租業', '承租人'),
  {
    name: '費用負擔（三）電費，有「其他」',
    type: 'master_lease',
    point: 5,
    missing: [P.electricityFee],
    blank: '（三）電費：\n□由出租人負擔。\n□由包租業負擔。\n□其他：＿＿＿。\n（四）瓦斯費：',
    chosen: { payment: { electricityFee: 'other', electricityFeeOtherNote: '依電表分攤' } },
    printed: '（三）電費：\n□由出租人負擔。\n□由包租業負擔。\n■其他：依電表分攤。\n（四）瓦斯費：',
  },
  {
    name: '費用負擔（三）電費，沒有「其他」',
    type: 'sublease',
    point: 6,
    missing: [P.electricityFee],
    blank: '（三）電費：\n□由包租業負擔。\n□由承租人負擔。\n□以用電度數計費者',
    chosen: { payment: { electricityFee: 'party_a' } },
    printed: '（三）電費：\n■由包租業負擔。\n□由承租人負擔。\n□以用電度數計費者',
  },
  {
    name: '電費由承租人負擔時的計費方式',
    type: 'sublease',
    point: 6,
    given: { payment: { electricityFee: 'party_b' } },
    missing: [P.electricityBilling],
    blank: '□非以用電度數計費者，包租業所收取之每期電費總金額，不得超過該租賃標的電費單之每期電費總額。',
    chosen: { payment: { electricityBilling: 'per_period' } },
    printed: '■非以用電度數計費者，包租業所收取之每期電費總金額，不得超過該租賃標的電費單之每期電費總額。',
  },
  notarizationRow('master_lease', 6, '出租人', '包租業'),
  notarizationRow('sublease', 7, '包租業', '承租人'),
  {
    name: '出借或以其他方式供他人居住',
    type: 'master_lease',
    point: 7,
    missing: [M.otherUse],
    blank: '出租人□同意□不同意包租業將本租賃住宅以出借或轉租以外之其他方式供他人居住使用。',
    chosen: { terms: { otherUse: 'not_allowed' } },
    printed: '出租人□同意■不同意包租業將本租賃住宅以出借或轉租以外之其他方式供他人居住使用。',
  },
  {
    name: '是否同意室內裝修',
    type: 'master_lease',
    point: 9,
    missing: [M.renovation],
    blank: '出租人□同意□不同意包租業將本租賃住宅之全部或一部分進行室內裝修。',
    chosen: { terms: { renovation: 'not_allowed' } },
    printed: '出租人□同意■不同意包租業將本租賃住宅之全部或一部分進行室內裝修。',
  },
  {
    name: '裝修費用由誰負擔',
    type: 'master_lease',
    point: 9,
    given: { terms: { renovation: 'allowed' } },
    missing: [M.renovationCostPayer],
    blank: '第一項室內裝修所需費用，由□出租人□包租業負擔或□其他＿＿＿。',
    chosen: { terms: { renovationCostPayer: 'other', renovationCostOtherNote: '雙方各半' } },
    printed: '第一項室內裝修所需費用，由□出租人□包租業負擔或■其他：雙方各半。',
  },
  {
    name: '裝修後的返還方式',
    type: 'master_lease',
    point: 9,
    given: { terms: { renovation: 'allowed' } },
    missing: [M.restoreOnReturn],
    blank: '第二項情形，包租業返還租賃住宅時，□應負責回復原狀□現況返還□其他＿＿＿。',
    chosen: { terms: { restoreOnReturn: 'other', restoreOtherNote: '保留系統櫃' } },
    printed: '第二項情形，包租業返還租賃住宅時，□應負責回復原狀□現況返還■其他：保留系統櫃。',
  },
  {
    name: '裝修後的返還方式',
    type: 'sublease',
    point: 10,
    missing: [S.restoreOnReturn],
    blank: '第一項情形，承租人返還租賃住宅時，□應負責回復原狀□現況返還□其他＿＿＿。',
    chosen: { terms: { restoreOnReturn: 'restore' } },
    printed: '第一項情形，承租人返還租賃住宅時，■應負責回復原狀□現況返還□其他＿＿＿。',
  },
];

const merge = (a: Patch = {}, b: Patch = {}): Patch => ({ payDay: b.payDay ?? a.payDay, payment: { ...a.payment, ...b.payment }, terms: { ...a.terms, ...b.terms } });

describe('由系統預設值印成約定的條款，改成雙方選', () => {
  it.each(ROWS.map((row) => [row.type, row.name, row] as const))('%s %s：沒選印空白勾選框並列為缺漏，選了照印、不再列', (type, _name, row) => {
    expect(bodyOf(type, row.point, row.given)).toContain(row.blank);
    const before = missingOf(type, row.given);
    for (const label of row.missing) expect(before).toContain(label);
    const chosen = merge(row.given, row.chosen);
    expect(bodyOf(type, row.point, chosen)).toContain(row.printed);
    const after = missingOf(type, chosen);
    for (const label of row.missing) expect(after).not.toContain(label);
  });

  it.each([
    ['master_lease', 5, 6],
    ['sublease', 6, 7],
  ] as const)('%s 其他費用與其他稅費是選填：沒填印「無」、不列缺漏，填了照印', (type, fee, tax) => {
    expect(bodyOf(type, fee)).toContain('（六）其他費用及其支付方式：無。');
    expect(bodyOf(type, tax)).toContain('（三）其他稅費及其支付方式：無。');
    expect(missingOf(type)).not.toContain(P.otherFeesNote);
    expect(missingOf(type)).not.toContain(P.otherTaxesNote);
    const patch: Patch = { payment: { otherFeesNote: '清潔費每月 300 元', otherTaxesNote: '依法令辦理' } };
    expect(bodyOf(type, fee, patch)).toContain('（六）其他費用及其支付方式：清潔費每月 300 元。');
    expect(bodyOf(type, tax, patch)).toContain('（三）其他稅費及其支付方式：依法令辦理。');
  });

  it('只做月繳：印每期繳一個月租金', () => {
    expect(bodyOf('master_lease', 3)).toContain('包租業每月租金為新臺幣（下同）30,000元整，每期應繳納1個月租金，');
    expect(bodyOf('sublease', 4)).toContain('承租人每月租金為新臺幣（下同）30,000元整，每期應繳納1個月租金，');
  });

  it.each([
    ['master_lease', 21, '包租業', '出租人'],
    ['sublease', 22, '承租人', '包租業'],
  ] as const)('%s 逕受強制執行的三款逐款勾，同意時至少勾一款', (type, point, lessee, lessor) => {
    const terms: LeaseNoticeTerms = { notarization: 'agreed', enforcement: 'agreed' };
    const label = type === 'master_lease' ? M.enforcementItems : S.enforcementItems;
    expect(missingOf(type, { terms })).toContain(label);
    const body = bodyOf(type, point, { terms: { ...terms, enforcementItems: ['vacate', 'deposit'] } });
    expect(body).toContain(`■（一）${lessee}如於租期屆滿後不返還租賃住宅。`);
    expect(body).toContain(`□（二）${lessee}未依約給付之欠繳租金、費用及${lessor}或租賃住宅所有權人代繳之管理費，或違約時應支付之金額。`);
    expect(body).toContain(`■（三）${lessor}如於租期屆滿或本契約終止時，應返還${lessee}之全部或一部押金。`);
  });
});

describe('留著的舊選擇不印成約定', () => {
  it('包租不同意室內裝修：費用與返還方式印空白，不列缺漏', () => {
    const patch: Patch = { terms: { renovation: 'not_allowed', renovationCostPayer: 'party_a', restoreOnReturn: 'other', restoreOtherNote: '保留系統櫃' } };
    const body = bodyOf('master_lease', 9, patch);
    expect(body).toContain('由□出租人□包租業負擔或□其他＿＿＿。');
    expect(body).toContain('□應負責回復原狀□現況返還□其他＿＿＿。');
    expect(body).not.toContain('保留系統櫃');
    for (const label of [M.renovationCostPayer, M.restoreOnReturn, M.restoreOtherNote]) expect(missingOf('master_lease', patch)).not.toContain(label);
  });

  it.each([
    ['master_lease', 6, 21, 20],
    ['sublease', 7, 22, 21],
  ] as const)('%s 不辦理公證、不約定電子通知時，留著的公證費、逕受強制執行與通知方式都印空白', (type, tax, other, notice) => {
    const patch: Patch = {
      payment: { notarizationFee: 3000, notarizationFeePayer: 'split', notarizationAgentFee: 1200, notarizationAgentFeePayer: 'party_a' },
      terms: { notarization: 'not_agreed', enforcement: 'agreed', enforcementItems: ['vacate'], electronicNotice: 'not_agreed', electronicNoticeWays: ['email'] },
    };
    expect(bodyOf(type, tax, patch)).not.toContain('■');
    expect(bodyOf(type, tax, patch)).not.toContain('3,000');
    expect(bodyOf(type, other, patch).match(/■/g)).toHaveLength(1);
    expect(bodyOf(type, notice, patch)).not.toContain('■');
    for (const label of [P.notarizationFee, P.notarizationAgentFee]) expect(missingOf(type, patch)).not.toContain(label);
  });

  it('`terms` 的舊鍵不影響新版本的條文與缺漏', () => {
    const old = {
      rentPaymentMethod: 'cash', feePayers: { management: 'party_a', water: 'party_a' }, otherUse: 'allowed', renovation: 'allowed', restoreOnReturn: 'as_is',
      earlyTermination: 'allowed', notarization: 'agreed', otherFeesNote: '舊的其他費用', electricityBilling: 'per_period',
    } as const;
    for (const [type, points] of [['master_lease', [3, 5, 6, 7, 9, 13, 20, 21]], ['sublease', [4, 6, 7, 10, 14, 21, 22]]] as const) {
      for (const point of points) expect(bodyOf(type, point, { extra: { terms: old } }), `${type} ${point}`).toBe(bodyOf(type, point));
      expect(missingOf(type, { extra: { terms: old } })).toEqual(missingOf(type, { extra: { terms: {} } }));
    }
  });
});

/** 兩筆車位、多層、多筆附屬建物與共有部分，用來印出填寫規則的每一種寫法。 */
const FULL_MARK: PremisesMark = {
  ...FILLED_PREMISES_MARK,
  landSubSection: undefined,
  mainFloors: [{ floor: '5', area: 40.12 }, { floor: '6', area: 30 }],
  accessoryBuildings: [{ use: '陽台', area: 5 }, { use: '露台', area: 3 }],
  commonParts: [{ buildingNo: '01235-000', rightsScope: '1/10', area: 5 }, { buildingNo: '01236-000', rightsScope: '1/20', area: 3 }],
  hasParking: true,
  carSpaces: 1,
  carParking: { level: 'below', floor: 'B1', kind: 'flat', spaceNo: '12' },
  motorcycleSpaces: 1,
  motorcycleParking: { level: 'above', floor: '1', spaceNo: '5' },
};

describe('租賃標的（包租第一條、轉租第二條，#1317）', () => {
  const SIDES = [['master_lease', 1], ['sublease', 2]] as const;

  it.each(SIDES)('%s：標示、建號、權利範圍、租賃範圍與查封照填寫的值印', (type, point) => {
    const body = bodyOf(type, point, { extra: { ...PREMISES, rightsScope: { kind: 'share', num: 1, den: 2 } } });
    expect(body).toContain('1、門牌：臺北市（示範）信義區測試路 1 號 5 樓（基地坐落測試段一小段123-4地號）。無門牌者，其房屋稅籍編號：＿＿＿或其位置略圖。');
    expect(body).toContain('2、專有部分建號01234-000，權利範圍2分之1，面積共計45.67平方公尺。');
    expect(body).toContain('4、車位：□有（汽車停車位＿＿＿個、機車停車位＿＿＿個）■無。');
    expect(body).toContain('5、□有■無設定他項權利');
    expect(body).toContain('6、□有■無查封登記。');
    expect(body).toContain('1、租賃住宅■全部□部分');
    expect(body).toContain('3、租賃附屬設備：□有■無附屬設備，若有，除另有附屬設備清單外，詳如後附租賃標的現況確認書（如附件一）。');
  });

  it.each(SIDES)('%s：出租一部分時印樓層、房間與面積，不印成全部；有設備時勾「有」', (type, point) => {
    const body = bodyOf(type, point, {
      extra: {
        ...PREMISES,
        premisesTerms: { ...FILLED_PREMISES_TERMS, scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 },
        equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' }],
      },
    });
    expect(body).toContain('租賃住宅□全部■部分：第3層■房間2間□第＿＿＿室，面積20平方公尺（如「租賃住宅位置格局示意圖」標註之租賃範圍）。');
    expect(body).toContain('3、租賃附屬設備：■有□無附屬設備');
  });

  it.each(SIDES)('%s：權利範圍沒有值時印空格', (type, point) => {
    expect(bodyOf(type, point, { extra: PREMISES })).toContain('專有部分建號01234-000，權利範圍＿＿＿，面積');
  });

  it.each(SIDES)('%s：不讀舊的標示說明與租賃範圍（terms.titleNote、scope、scopeNote）', (type, point) => {
    const old = { titleNote: '舊的標示說明', scope: 'part', scopeNote: '舊的位置' } as const;
    expect(bodyOf(type, point, { extra: { ...PREMISES, terms: old } })).toBe(bodyOf(type, point, { extra: PREMISES }));
    expect(missingOf(type, { extra: { ...PREMISES, terms: old } })).toEqual(missingOf(type, { extra: { ...PREMISES, terms: {} } }));
  });

  it.each(SIDES)('%s：有填寫時才出現的寫法都登記在填寫規則，公告原文與印出的文字都對得上', (type, point) => {
    const official = canonical(officialBody(type, point));
    const terms = { ...FILLED_PREMISES_TERMS, parkingUse: 'all_day' } as const;
    const printed = [FULL_MARK, FILLED_PREMISES_MARK, { ...FILLED_PREMISES_MARK, landSubSection: undefined }]
      .map((premises) => canonical(bodyOf(type, point, { extra: { ...PREMISES, premises, premisesTerms: terms } })))
      .join('\n');
    const rules = LEASE_FAMILY_FILLING_RULES[type].filter((d) => d.where === `第${clauseNumeral(point)}點`);
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(official, rule.official).toContain(canonical(rule.official));
      expect(printed, rule.ours).toContain(canonical(rule.ours));
    }
  });

  it.each(SIDES)('%s：標示與租賃範圍沒填的項目列為缺漏，名稱和住宅租賃相同；填好就不列', (type) => {
    const labels = [T.buildingNo, '基地坐落：段', '地號', '專有部分面積共計', '主建物各層面積', '主建物用途', '車位', T.encumbrance, T.seizure, T.scope];
    const before = missingOf(type);
    for (const label of labels) expect(before.filter((m) => m === label), label).toHaveLength(1);
    const after = missingOf(type, { extra: PREMISES });
    for (const label of labels) expect(after).not.toContain(label);
    // 出租一部分：樓層、房間、面積與示意圖都要有
    const part = missingOf(type, { extra: { ...PREMISES, premisesTerms: { ...FILLED_PREMISES_TERMS, scope: 'part' } } });
    for (const label of [T.partFloor, T.partRoom, T.partArea, T.layoutDiagram]) expect(part, label).toContain(label);
  });

  it.each([['master_lease', 5], ['sublease', 4]] as const)('%s v%i 不檢查租賃標的，也不印新的寫法', (type, templateVersion) => {
    const missing = missingOf(type, { extra: { templateVersion } });
    for (const label of [T.buildingNo, T.scope, T.seizure, '車位']) expect(missing).not.toContain(label);
    expect(bodyOf(type, type === 'master_lease' ? 1 : 2, { extra: { templateVersion, terms: { titleNote: '舊的標示說明' } } })).toContain('舊的標示說明');
  });
});

describe('租金與押金（#1492）', () => {
  it.each([['master_lease', 5], ['sublease', 4]] as const)('%s：新範本的押金空白、租金不是正數列為缺漏，押金填 0 算有填；上一版（v%i）照舊', (type, previous) => {
    expect(missingOf(type, { extra: { deposit: null } })).toContain('押金');
    expect(missingOf(type, { extra: { deposit: 0 } })).not.toContain('押金');
    for (const rent of [0, -1]) expect(missingOf(type, { extra: { rent, deposit: 0 } })).toContain('月租金（必須大於 0）');
    expect(missingOf(type, { extra: { rent: null } }).filter((m) => m.startsWith('月租金'))).toEqual(['月租金']);
    const old = missingOf(type, { extra: { templateVersion: previous, rent: 0, deposit: null } });
    for (const label of ['押金', '月租金（必須大於 0）']) expect(old).not.toContain(label);
  });
});

describe('停車位每月管理費（#1317）：有沒有車位只看租賃標的', () => {
  const SIDES = [['master_lease', 5], ['sublease', 6]] as const;
  const at = (hasParking: boolean | undefined, payment: LeasePaymentTerms): Patch => ({ payment, extra: { ...PREMISES, premises: { ...FILLED_PREMISES_MARK, hasParking } } });

  it.each(SIDES)('%s：有車位、由承租的一方負擔、沒填金額時列缺漏；填 0 算有填', (type, point) => {
    expect(missingOf(type, at(true, { managementFee: 'party_b' })).filter((m) => m === P.parkingFeeMonthly)).toHaveLength(1);
    expect(missingOf(type, at(true, { managementFee: 'party_b', parkingFeeMonthly: 0 }))).not.toContain(P.parkingFeeMonthly);
    expect(bodyOf(type, point, at(true, { managementFee: 'party_b', parkingFeeMonthly: 0 }))).toContain('停車位每月0元整。');
    expect(missingOf(type, at(true, { managementFee: 'party_a' }))).not.toContain(P.parkingFeeMonthly);
  });

  it.each(SIDES)('%s：沒有車位時不列缺漏，留著的金額也不印', (type, point) => {
    const patch = at(false, { managementFee: 'party_b', managementFeeMonthly: 1500, parkingFeeMonthly: 900 });
    expect(missingOf(type, patch)).not.toContain(P.parkingFeeMonthly);
    expect(bodyOf(type, point, patch)).toContain('租賃住宅每月1,500元整。\n停車位每月＿＿＿元整。');
  });

  it.each(SIDES)('%s：附件一選「無停車位」而租賃標的有車位時，照租賃標的印填的金額，不列缺漏', (type, point) => {
    const annex = { version: 1, filledOn: '', choices: { parking: 'no' }, values: {} };
    const patch = at(true, { managementFee: 'party_b', parkingFeeMonthly: 900 });
    const both: Patch = { ...patch, extra: { ...patch.extra, conditionAnnex: annex } };
    expect(bodyOf(type, point, both)).toContain('停車位每月900元整。');
    expect(missingOf(type, both)).not.toContain(P.parkingFeeMonthly);
  });
});

describe('附件一的管理費帶到費用條文', () => {
  it.each([
    ['master_lease', 5],
    ['sublease', 6],
  ] as const)('%s：第 11 項的月繳金額帶到費用條文並算已填；租賃標的沒有車位時不印停車位金額', (type, point) => {
    const annex = { version: 1, filledOn: '', choices: { committee: 'yes', managementFee: 'monthly', parkingFee: 'monthly' }, values: { managementFeeMonthly: '1500', parkingFeeMonthly: '800' } };
    const patch = (hasParking: boolean): Patch => ({ payment: { managementFee: 'party_b' }, extra: { conditionAnnex: annex, premises: { ...FILLED_PREMISES_MARK, hasParking } } });
    expect(bodyOf(type, point, patch(true))).toContain('租賃住宅每月1,500元整。\n停車位每月800元整。');
    for (const label of [P.managementFeeMonthly, P.parkingFeeMonthly]) expect(missingOf(type, patch(true))).not.toContain(label);
    expect(missingOf(type, { payment: { managementFee: 'party_b' } })).toContain(P.managementFeeMonthly);
    expect(bodyOf(type, point, patch(false))).toContain('租賃住宅每月1,500元整。\n停車位每月＿＿＿元整。');
  });
});

describe('當事人與管理人員的聯絡資料（包租第二十三條、轉租第二十四條，#1317）', () => {
  const PLATFORM = { entityName: '測試包租公司', taxId: '12345678', licenseNo: '測試包租字第 1 號' };
  const MANAGER_ID = { name: '張經理', certificateNo: '（114）測試登字第 000001 號' };
  const CONTACTS = {
    master_lease: { ...FILLED_MASTER_LEASE_CONTACTS, partyB: { ...FILLED_MASTER_LEASE_CONTACTS.partyB, ...PLATFORM }, manager: { ...FILLED_MASTER_LEASE_CONTACTS.manager, ...MANAGER_ID } },
    sublease: { ...FILLED_SUBLEASE_CONTACTS, partyA: { ...FILLED_SUBLEASE_CONTACTS.partyA, ...PLATFORM }, manager: { ...FILLED_SUBLEASE_CONTACTS.manager, ...MANAGER_ID } },
  };
  const OPERATOR_LINE = (email: string) =>
    `（二）包租業之公司名稱：測試包租公司、代表人姓名：王代表、統一編號：12345678、登記證字號：測試包租字第 1 號、營業地址：臺北市（示範）中正區測試路 30 號、聯絡電話：02-0000-3333、電子郵件信箱：${email}。`;
  const MANAGER_LINE = '（三）租賃住宅管理人員之姓名：張經理、證書字號：（114）測試登字第 000001 號、通訊地址：臺北市（示範）中正區測試路 30 號 2 樓、聯絡電話：0933-000-444、電子郵件信箱：manager@example.com。';

  it('包租：出租人、包租業、管理人員照公告的次序與項目印', () => {
    expect(bodyOf('master_lease', 23, { extra: { terms: CONTACTS.master_lease } }).split('\n')).toEqual([
      '本契約應記載當事人、租賃住宅管理人員及其基本資料如下：',
      `（一）出租人之姓名：甲方公司、戶籍地址：${FILLED_LESSOR_CONTACT.registeredAddress}、通訊地址：${FILLED_LESSOR_CONTACT.mailingAddress}、聯絡電話：${FILLED_LESSOR_CONTACT.phone}。`,
      OPERATOR_LINE('b@example.com'),
      MANAGER_LINE,
    ]);
  });

  it('轉租：承租人、包租業、管理人員照公告的次序與項目印', () => {
    expect(bodyOf('sublease', 24, { extra: { terms: CONTACTS.sublease } }).split('\n')).toEqual([
      '本契約應記載當事人、租賃住宅管理人員及其基本資料如下：',
      `（一）承租人之姓名：乙方公司、戶籍地址：${FILLED_LESSEE_CONTACT.registeredAddress}、通訊地址：${FILLED_LESSEE_CONTACT.mailingAddress}、聯絡電話：${FILLED_LESSEE_CONTACT.phone}。`,
      OPERATOR_LINE('a@example.com'),
      MANAGER_LINE,
    ]);
  });

  it.each([['master_lease', 23, 'partyA', '出租人'], ['sublease', 24, 'partyB', '承租人']] as const)('%s：個人那一方是公司時印名稱與營業登記地址；不印統一編號', (type, point, key, title) => {
    const terms = { ...CONTACTS[type], [key]: { ...CONTACTS[type][key], kind: 'company' } };
    const line = bodyOf(type, point, { extra: { terms } }).split('\n')[1];
    expect(line).toMatch(new RegExp(`^（一）${title}之名稱：.+、營業登記地址：.+、通訊地址：.+、聯絡電話：.+。$`));
    expect(line).not.toMatch(/統一編號|身分證/);
    expect(bodyOf(type, point, { extra: { terms: CONTACTS[type] } }).split('\n')[1]).not.toMatch(/統一編號|身分證/);
  });

  const PERSON = { master_lease: ['出租人戶籍地址', '出租人通訊地址', '出租人聯絡電話'], sublease: ['次承租人通訊地址', '承租人戶籍地址', '承租人聯絡電話'] };
  const OTHERS = ['包租業代表人姓名', '包租業營業地址', '包租業聯絡電話', '租賃住宅管理人員通訊地址', '租賃住宅管理人員聯絡電話', '租賃住宅管理人員電子郵件信箱'];
  it.each(['master_lease', 'sublease'] as const)('%s：公告列的每一項沒填都列缺漏，而且只列一次；填好就不列', (type) => {
    const before = missingOf(type);
    for (const label of [...PERSON[type], ...OTHERS]) expect(before.filter((m) => m === label), label).toHaveLength(1);
    expect(before.filter((m) => m.endsWith('通訊地址'))).toHaveLength(2);
    expect(new Set(before).size).toBe(before.length);
    const after = missingOf(type, { extra: { terms: CONTACTS[type] } });
    for (const label of [...PERSON[type], ...OTHERS]) expect(after).not.toContain(label);
  });

  it.each([['master_lease', 5, 23], ['sublease', 4, 24]] as const)('%s v%i：不檢查新的項目，條文照舊', (type, templateVersion, point) => {
    const missing = missingOf(type, { extra: { templateVersion } });
    for (const label of [...PERSON[type], ...OTHERS].filter((l) => l !== '包租業代表人姓名' && l !== '次承租人通訊地址')) expect(missing).not.toContain(label);
    expect(bodyOf(type, point, { extra: { templateVersion, terms: CONTACTS[type] } })).toContain('，電子郵件信箱：a@example.com');
  });

  it.each([['master_lease', 20, '出租人 0912-000-111、包租業 02-0000-3333'], ['sublease', 21, '包租業 02-0000-3333、承租人 0922-000-222']] as const)(
    '%s：電子通知選手機簡訊或即時通訊軟體時印雙方的聯絡電話，看得出送到哪裡；沒選時不印，也不列缺漏',
    (type, point, phones) => {
      const body = (ways: ('email' | 'sms' | 'messaging')[]) => bodyOf(type, point, { terms: { electronicNotice: 'agreed', electronicNoticeWays: ways }, extra: { terms: CONTACTS[type] } });
      expect(body(['sms'])).toContain(`□電子郵件信箱：＿＿＿■手機簡訊：${phones}□即時通訊軟體以文字顯示方式為之。`);
      expect(body(['messaging'])).toContain(`□手機簡訊■即時通訊軟體：${phones}以文字顯示方式為之。`);
      expect(body(['email'])).not.toMatch(/0912|0922|02-0000/);
    },
  );

  it.each([['master_lease', '出租人聯絡電話'], ['sublease', '包租業聯絡電話']] as const)(
    '%s：附件三的聯絡方式選「同本契約基本資料」時，負責修繕那一方的電話沒填會列缺漏，所以契約一定印得出來',
    (type, label) => {
      const annex =
        type === 'master_lease'
          ? { ...FILLED_MASTER_ANNEXES, repairAnnex: { ...FILLED_MASTER_ANNEXES.repairAnnex, contact: 'clause' } }
          : { operatorRepairAnnex: { ...FILLED_OPERATOR_REPAIR_ANNEX, contact: 'clause' } };
      const terms = { ...CONTACTS[type], partyA: { ...CONTACTS[type].partyA, phone: '' } };
      expect(missingOf(type, { extra: { ...annex, terms } as never })).toContain(label);
      expect(missingOf(type, { extra: { ...annex, terms: CONTACTS[type] } as never })).not.toContain(label);
    },
  );
});

describe('有填寫時才出現的寫法都登記（#1316、#1317）', () => {
  it.each([
    ['master_lease', 9, 20, 23],
    ['sublease', 10, 21, 24],
  ] as const)('%s：裝修選「其他」的冒號、電子通知的稱謂與電話、公司的名稱', (type, renovation, notice, parties) => {
    const company = type === 'master_lease' ? { partyA: { kind: 'company' as const } } : { partyB: { kind: 'company' as const } };
    const patch: Patch = {
      terms: { renovation: 'allowed', renovationCostPayer: 'other', restoreOnReturn: 'other', electronicNotice: 'agreed', electronicNoticeWays: ['email', 'sms', 'messaging'] },
      extra: { landlordName: '', tenantName: '', landlordEmail: '', tenantEmail: '', terms: company },
    };
    for (const point of [renovation, notice, parties]) {
      const where = `第${clauseNumeral(point)}點`;
      const rules = LEASE_FAMILY_FILLING_RULES[type].filter((d) => d.where === where);
      expect(rules.length, where).toBeGreaterThan(0);
      const official = canonical(officialBody(type, point));
      const printed = canonical(bodyOf(type, point, patch));
      for (const rule of rules) {
        expect(official, rule.official).toContain(canonical(rule.official));
        expect(printed, rule.ours).toContain(canonical(rule.ours));
      }
    }
  });
});

describe('送簽前的缺漏', () => {
  it('包租 v6：照公告點次列出，排在契約的必填欄位之後、附件之前；全部選好時沒有缺漏', () => {
    const filled = { ...FILLED_MASTER_ANNEXES, ...PREMISES, terms: FILLED_MASTER_LEASE_CONTACTS };
    expect(missingOf('master_lease', { extra: filled })).toEqual([
      P.payDay, P.rentPayment, P.managementFee, P.waterFee, P.electricityFee, P.gasFee, P.internetFee,
      M.otherUse, M.renovation, M.earlyTermination, M.electronicNotice, M.notarization,
    ]);
    const chosen: Patch = {
      payDay: 5,
      payment: { rentPayment: 'cash', managementFee: 'party_a', waterFee: 'party_b', electricityFee: 'party_b', gasFee: 'party_b', internetFee: 'party_b' },
      terms: { otherUse: 'not_allowed', renovation: 'not_allowed', earlyTermination: 'not_allowed', electronicNotice: 'not_agreed', notarization: 'not_agreed' },
      extra: filled,
    };
    expect(missingOf('master_lease', chosen)).toEqual([]);
  });

  it('包租 v5、轉租 v4 不檢查這些項目', () => {
    for (const [type, templateVersion] of [['master_lease', 5], ['sublease', 4]] as const) {
      const missing = missingOf(type, { extra: { templateVersion } });
      for (const label of [P.payDay, P.rentPayment, P.waterFee, M.earlyTermination, M.notarization]) expect(missing, type).not.toContain(label);
    }
  });
});
