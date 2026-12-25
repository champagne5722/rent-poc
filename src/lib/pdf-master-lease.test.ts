import { describe, expect, it } from 'vitest';
import { contractPdfRenderer } from './contract-pdf';
import { templatesFor, unreviewedNotice } from './template-registry';
import { MASTER_LEASE_TEMPLATE_V4 } from './clause-library';
import { MASTER_LEASE_ADDITIONS } from './master-lease-clauses';
import { signatureBlockLayout, statusAnnexStampBaseline } from './pdf-layout';
import { OFFICIAL_CONDITION_ITEMS } from './master-lease-annex/official.fixture';
import { pageText, readPdfItems, squash } from './pdf-text-kit';
import goldenV3 from './pdf-master-lease-v3.golden.json';
import goldenV4 from './pdf-master-lease-v4.golden.json';
import type { MasterLeaseContractFields } from './types';

// 包租契約書的 PDF（#862）。v3 的對照檔在加入附件一之前產出，證明舊版範本的輸出不變（ADR-0005）。

const MASTER_FIELDS: MasterLeaseContractFields = {
  landlordName: '林屋主',
  landlordEmail: 'owner@example.com',
  tenantName: '安居包租股份有限公司',
  tenantEmail: 'ops@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市信義區松仁路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  rent: 38000,
  deposit: 76000,
  startDate: '2027-01-01',
  endDate: '2029-12-31',
  payDay: 5,
  extra: '',
  equipmentAnnex: [
    { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' },
    { movableId: '01MVB0000000000000CQWABPNQ', provider: 'host', name: '空氣清淨機', quantity: 1, repair: 'tenant', note: '' },
  ],
  routing: { caseKind: 'master_lease', brokerMediated: false },
  templateId: 'master-lease-agreement',
  templateVersion: 3,
  clauses: [],
};

const render = (fields: MasterLeaseContractFields) => contractPdfRenderer('master_lease')!.renderWithPages(fields, {});

describe('舊版範本的 PDF 不變（對照檔）', () => {
  it('v3：逐字位置與加入附件一之前一致', async () => {
    const { pdf, pages } = await render(MASTER_FIELDS);
    expect(await readPdfItems(pdf)).toEqual(goldenV3);
    expect(pages.statusAnnexPage).toBeNull();
  });

  it.each([1, 2])('v%i：除了標題都與 v3 相同', async (templateVersion) => {
    const items = await readPdfItems((await render({ ...MASTER_FIELDS, templateVersion })).pdf);
    expect(items[0].slice(1)).toEqual(goldenV3[0].slice(1));
    expect(items.slice(1)).toEqual(goldenV3.slice(1));
    expect(items.map(pageText).join('')).not.toContain(squash('附件一'));
  });
});

/** v4 的欄位。附件一填了一部分，其餘印官方的空白表單。 */
const MASTER_FIELDS_V4: MasterLeaseContractFields = {
  ...MASTER_FIELDS,
  templateVersion: 4,
  contractDate: '2026-12-20',
  conditionAnnex: {
    version: 1,
    filledOn: '2026-12-18',
    choices: { leak: 'yes', leakHandling: 'repair', 'equipment:冷氣': 'on' },
    values: { leakPlace: '浴室天花板', 'equipment:冷氣': '2' },
  },
};

const MANAGER = { 'lease.self_managed_lessee_master_lessor.practitioner': { name: '陳怡君', title: '租賃住宅管理人員', entityName: '安居包租股份有限公司' } };

describe('範本 v4：附件一放進同一份文件', () => {
  const read = async (fields: MasterLeaseContractFields, practitioners = {}) => {
    const { pdf, pages } = await contractPdfRenderer('master_lease')!.renderWithPages(fields, practitioners);
    const items = await readPdfItems(pdf);
    return { items, texts: items.map(pageText), pages };
  };

  it('對照檔：逐字位置', async () => {
    expect((await read(MASTER_FIELDS_V4, MANAGER)).items).toEqual(goldenV4);
  });

  // #1521：存簽名框時用空的指派算頁數（src/lib/contracts/preview-pdf.ts），編輯器的預覽印了執業人員。兩者頁數必須相同
  it('簽署欄印不印執業人員，頁數相同', async () => {
    expect((await read(MASTER_FIELDS_V4, MANAGER)).pages.pageCount).toBe((await read(MASTER_FIELDS_V4)).pages.pageCount);
  });

  // #1536：v5 以後由登錄表列出，新增版本時自動納入
  const LATER_VERSIONS = templatesFor('master_lease').map((t) => t.version).filter((version) => version >= 5);
  it('登錄表有 v5 以後的版本可以檢查', () => expect(LATER_VERSIONS).toContain(5));
  it.each(LATER_VERSIONS.flatMap((version) => [[version, 'online'], [version, 'paper']] as const))('v%i（%s）：簽署欄印不印執業人員，頁數相同', async (templateVersion, signingMethod) => {
    const fields = { ...MASTER_FIELDS_V4, templateVersion };
    const pagesWith = async (practitioners: Parameters<typeof renderer.renderWithPages>[1]) => {
      const { pdf } = await renderer.renderWithPages(fields, practitioners, { signingMethod });
      return (await readPdfItems(pdf)).map(pageText);
    };
    const renderer = contractPdfRenderer('master_lease')!;
    const [printed, blank] = [await pagesWith(MANAGER), await pagesWith({})];
    expect(printed.join('')).toContain('陳怡君');
    expect(blank.join('')).not.toContain('陳怡君');
    expect(printed).toHaveLength(blank.length);
  });

  it('附件一排在契約簽名頁之後，12 項都在，第一條指到附件一', async () => {
    const { texts, pages } = await read(MASTER_FIELDS_V4);
    expect(texts.join('')).toContain(squash('詳如後附租賃標的現況確認書（如附件一）'));
    const annex = texts.slice(pages.signaturePage + 1).join('');
    expect(annex).toContain(squash('附件一 租賃標的現況確認書'));
    expect(annex).toContain(squash('填表日期民國115年12月18日'));
    expect(annex).toContain(squash('■有□無滲漏水之情形，滲漏水處：浴室天花板。'));
    expect(OFFICIAL_CONDITION_ITEMS).toHaveLength(12);
    for (const head of ['未登記之改建', '建物型態：', '汽車停車位種類及編號', '住宅用火災警報器', '滲漏水', '輻射屋檢測', '氯離子', '非自然死亡', '供水及排水', '公寓大廈規約', '管理委員會', '附屬設備項目如下']) {
      expect(annex).toContain(head);
    }
  });

  it('第十條第二項是應約定事項第十點第二項的原文', async () => {
    const all = (await read(MASTER_FIELDS_V4)).texts.join('');
    expect(all).toContain(
      '前項第二款、第四款之同意轉租及負擔修繕費用之項目、範圍，如附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」及附件三「出租人負擔修繕費用之項目及範圍確認書」。',
    );
    expect(all).not.toContain('即為提供前項第二款之同意書');
  });

  it('附件一的簽署欄是出租人、包租業、租賃住宅管理人員，落點和簽署欄的版面常數相同', async () => {
    const { items, texts, pages } = await read(MASTER_FIELDS_V4, MANAGER);
    const page = pages.statusAnnexPage!;
    expect(texts[page]).toMatch(/出租人：林屋主.*簽章：.*包租業：安居包租股份有限公司.*簽章：.*租賃住宅管理人員：陳怡君.*簽章：.*簽章日期/);
    const spots = signatureBlockLayout([{ role: 'party_a' }, { role: 'party_b' }, { role: 'practitioner' }]);
    expect(items[page].filter((i) => i.str === '簽章：').map((i) => i.y)).toEqual(spots.map((s) => Math.round(s.stampBaseline * 100) / 100));
  });

  it('附件三排在附件一之後，只有出租人簽章，落點固定', async () => {
    const { items, texts, pages } = await read(MASTER_FIELDS_V4);
    const page = pages.repairAnnexPage!;
    expect(page).toBe(pages.statusAnnexPage! + 1);
    expect(texts[page]).toContain(squash('附件三'));
    expect(texts[page]).toContain('出租人負擔修繕費用之項目及範圍確認書');
    const stamps = items.slice(page).flatMap((p, i) => p.filter((t) => t.str === '簽章：').map((t) => [i, t.y]));
    expect(stamps).toEqual([[0, Math.round(statusAnnexStampBaseline() * 100) / 100]]);
    expect(texts[page]).toContain('出租人：林屋主');
    const table = texts.slice(page + 1).join('');
    for (const word of ['大門', '落地門窗', '洗臉台', '牆壁', '附註', '修繕聯絡方式']) expect(table).toContain(word);
  });

  it('火災警報器：交付前由出租人設置，租賃期間由包租業維護；v3 沒有這一段', async () => {
    const text = '由出租人於交付租賃住宅前設置，現況記載於附件一；租賃期間由包租業維護。';
    expect((await read(MASTER_FIELDS_V4)).texts.join('')).toContain(text);
    expect((await read(MASTER_FIELDS)).texts.join('')).not.toContain(text);
    expect(MASTER_LEASE_ADDITIONS.map((d) => [d.where, d.ours.includes(text)])).toEqual([['第二十一條', true]]);
  });

  it('有經紀業者居間時，經紀人不在附件一簽章', async () => {
    const { texts, pages } = await read({ ...MASTER_FIELDS_V4, routing: { caseKind: 'master_lease', brokerMediated: true } });
    expect(texts[pages.signaturePage]).toContain('不動產經紀人');
    expect(texts[pages.statusAnnexPage!]).not.toContain('不動產經紀人');
  });

  it('還沒填附件一時印官方的空白表單，設備由契約的設備清單帶入', async () => {
    const { texts, pages } = await read({ ...MASTER_FIELDS_V4, conditionAnnex: undefined });
    const annex = texts.slice(pages.signaturePage + 1).join('');
    expect(annex).toContain('■冷氣2臺');
    expect(annex).toContain(squash('■其他空氣清淨機×1'));
    expect(annex).toContain('□有□無滲漏水');
  });

  it('填得很長時換頁，文字不會掉', async () => {
    const leakPlace = '浴室天花板靠近外牆的位置，'.repeat(80);
    const { texts } = await read({ ...MASTER_FIELDS_V4, conditionAnnex: { ...MASTER_FIELDS_V4.conditionAnnex!, values: { leakPlace } } });
    expect(texts.join('').split('浴室天花板靠近外牆').length - 1).toBeGreaterThanOrEqual(75);
    expect(texts.join('')).toContain('以現況交屋');
  });

  it('每一頁都印「未經法務審閱」，寫合約綁的範本版本', async () => {
    const { texts } = await read(MASTER_FIELDS_V4);
    const notice = unreviewedNotice(MASTER_LEASE_TEMPLATE_V4)!;
    expect(notice).toContain('範本 v4');
    expect(notice).toContain('未經法務審閱');
    for (const text of texts) expect(text).toContain(squash(notice));
  });
});

describe('範本 v5：契約書與三份附件用同一個簽約日（#1315）', () => {
  const read = async (fields: MasterLeaseContractFields, signingMethod?: 'online' | 'paper') => {
    const { pdf, pages } = await contractPdfRenderer('master_lease')!.renderWithPages(fields, MANAGER, signingMethod ? { signingMethod } : {});
    const texts = (await readPdfItems(pdf)).map(pageText);
    return { texts, pages, all: texts.join('') };
  };
  const V5 = { ...MASTER_FIELDS_V4, templateVersion: 5 };

  it('線上：第二十二條、簽署欄、附件一、附件三都以租賃雙方完成電子簽署之日為準，不印業者填的日期', async () => {
    const { texts, pages, all } = await read(V5, 'online');
    expect(all).toContain(squash('自租賃雙方完成電子簽署之日（簽約日）起生效'));
    expect(texts[pages.signaturePage]).toContain(squash('中華民國　簽約日以租賃雙方完成電子簽署之日為準'));
    expect(texts[pages.statusAnnexPage!]).toContain(squash('簽章日期：以租賃雙方完成電子簽署之日（簽約日）為準'));
    expect(texts[pages.repairAnnexPage!]).toContain(squash('並於租賃雙方完成電子簽署之日簽訂住宅包租契約書在案'));
    expect(texts[pages.repairAnnexPage!]).toContain(squash('中華民國　簽署日期以租賃雙方完成電子簽署之日（簽約日）為準'));
    expect(all).not.toContain(squash('115年12月20日'));
  });

  it('還沒選簽署方式的預覽用線上的寫法', async () => {
    expect((await read(V5)).all).not.toContain(squash('115年12月20日'));
  });

  it('紙本：契約書與附件一、附件三印同一天', async () => {
    const { texts, pages, all } = await read(V5, 'paper');
    expect(all).toContain(squash('本契約自民國115年12月20日（簽約日）起生效'));
    expect(texts[pages.signaturePage]).toContain(squash('中華民國115年12月20日'));
    expect(texts[pages.statusAnnexPage!]).toContain(squash('簽章日期：115年12月20日'));
    expect(texts[pages.repairAnnexPage!]).toContain(squash('並於民國115年12月20日簽訂'));
    expect(texts[pages.repairAnnexPage!]).toContain(squash('中華民國115年12月20日'));
    expect(all).not.toContain('電子簽署');
  });

  it('紙本沒填立約日：印底線', async () => {
    const { texts, pages } = await read({ ...V5, contractDate: '' }, 'paper');
    expect(texts[pages.statusAnnexPage!]).toContain(squash('簽章日期：＿年＿月＿日'));
  });
});

describe('範本 v4 的輸出不變（#1315 之前的寫法）', () => {
  const read = async (signingMethod: 'online' | 'paper') => {
    const { pdf, pages } = await contractPdfRenderer('master_lease')!.renderWithPages(MASTER_FIELDS_V4, MANAGER, { signingMethod });
    const texts = (await readPdfItems(pdf)).map(pageText);
    return { texts, pages, all: texts.join('') };
  };

  it('線上：第二十二條與簽署欄印立約日，附件一、附件三寫電子簽署完成日（對照檔另見上方）', async () => {
    const { texts, pages, all } = await read('online');
    expect(all).toContain(squash('自民國115年12月20日（簽約日）起生效'));
    expect(texts[pages.signaturePage]).toContain(squash('中華民國115年12月20日'));
    expect(texts[pages.statusAnnexPage!]).toContain(squash('簽章日期：以電子簽署完成日為準'));
    expect(texts[pages.repairAnnexPage!]).toContain(squash('並於民國115年12月20日簽訂'));
    expect(texts[pages.repairAnnexPage!]).toContain(squash('中華民國　簽署日期以電子簽署完成日為準'));
    expect(all).not.toContain('租賃雙方完成電子簽署之日');
  });

  it('紙本：附件一、附件三的簽署欄是官方的空白日期', async () => {
    const { texts, pages, all } = await read('paper');
    expect(all).toContain(squash('本契約自民國115年12月20日（簽約日）起生效，租賃雙方各執一份契約正本。'));
    expect(texts[pages.statusAnnexPage!]).toContain(squash('簽章日期：＿年＿月＿日'));
    expect(texts[pages.repairAnnexPage!]).toContain(squash('中華民國＿年＿月＿日'));
  });
});
