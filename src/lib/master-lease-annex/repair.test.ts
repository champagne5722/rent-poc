import { describe, expect, it } from 'vitest';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import { REPAIR_ANNEX_DEVIATIONS, blankRepairAnnex, renderRepairAnnex, repairAnnexFromScopeNote, repairAnnexIssues, repairAnnexSigningDateLine, type RepairAnnex } from './repair';
import { OFFICIAL_REPAIR } from './repair-official.fixture';

// 附件三「出租人負擔修繕費用之項目及範圍確認書」（#862）。

const PARTIES = { lessorName: '', operatorName: '', contractDate: null };
const DOOR = { quantity: '1', handover: 'as_is', damage: 'operator', cost: 'lessor' } as const;
const FILLED: RepairAnnex = { version: 1, entries: { '室外:大門': DOOR }, extras: [], contact: 'clause', contactNote: '' };

describe('條文對得回官方原文', () => {
  const doc = renderRepairAnnex(blankRepairAnnex(), PARTIES);

  it('本文、明細表與附註逐字相同，兩個條號由平台填入', () => {
    expect(doc.number).toBe('附件三');
    expect(doc.title).toBe(OFFICIAL_REPAIR.title);
    expect(doc.body).toContain('依本契約第十條第二項約定');
    expect(canonical(doc.body.replace('第十條第二項', '第條第項'))).toBe(canonical(OFFICIAL_REPAIR.body));
    expect(doc.addressee).toEqual(['此致', '包租業']);
    expect(doc.scheduleTitle).toBe(OFFICIAL_REPAIR.scheduleTitle);
    expect(doc.columns.slice(1)).toEqual(OFFICIAL_REPAIR.columns);
    expect(doc.notes.map((n) => canonical(n).replace('第二十三條', '第條'))).toEqual(OFFICIAL_REPAIR.notes.map(canonical));
  });

  it('每一個區域的設備與順序都和官方相同，每一列都有三組勾選', () => {
    const official = Object.entries(OFFICIAL_REPAIR.items).flatMap(([area, items]) => items.map((item) => [area, item]));
    expect(doc.rows.map((r) => [r[0], canonical(r[1])])).toEqual(official);
    for (const row of doc.rows) {
      expect(canonical(row[2])).toBe(OFFICIAL_REPAIR.handover);
      expect(canonical(row[3])).toBe(canonical(OFFICIAL_REPAIR.payer));
      expect(canonical(row[4])).toBe(canonical(OFFICIAL_REPAIR.payer));
    }
  });
});

describe('填寫', () => {
  it('印出數量、勾選、當事人與日期', () => {
    const doc = renderRepairAnnex(FILLED, { lessorName: '林屋主', operatorName: '安居包租股份有限公司', contractDate: '2026-12-20' });
    expect(doc.body).toContain('出租人林屋主將住宅出租予包租業安居包租股份有限公司，並於民國115年12月20日簽訂');
    expect(doc.rows[0]).toEqual(['室外', '大門×1', '■現狀\n□修繕後點交', '■包租業\n□出租人\n□其他：＿＿＿', '□包租業\n■出租人\n□其他：＿＿＿', '']);
    expect(doc.notes[3]).toContain('■同本契約第二十三條');
  });

  it('契約原本填的修繕範圍帶進「其他」的第一列，由出租人負擔', () => {
    const rows = renderRepairAnnex(repairAnnexFromScopeNote('屋頂與外牆滲漏'), PARTIES).rows;
    expect(rows[25].slice(0, 2)).toEqual(['其他', '屋頂與外牆滲漏']);
    expect(rows[25][4]).toContain('■出租人');
    expect(repairAnnexFromScopeNote(' ')).toEqual(blankRepairAnnex());
  });

  it('形狀不對的資料當成沒填，不拋出例外', () => {
    const broken = { entries: { '室外:大門': 3, x: {} }, extras: 'a', contact: 5 } as unknown as RepairAnnex;
    expect(renderRepairAnnex(broken, PARTIES)).toEqual(renderRepairAnnex(blankRepairAnnex(), PARTIES));
  });
});

describe('缺欄位', () => {
  it('填完沒有問題', () => expect(repairAnnexIssues(FILLED)).toEqual([]));

  it('空白時要求至少一項與聯絡方式', () => {
    expect(repairAnnexIssues(blankRepairAnnex())).toEqual(['附件三請至少填一項設備或設施', '附件三請選修繕聯絡方式']);
  });

  it.each<[string, Partial<RepairAnnex>, string]>([
    ['一列沒填完', { entries: { '室外:大門': { ...DOOR, cost: null } } }, '附件三「室外 大門」請選修繕費用之負擔'],
    ['修繕後點交要寫方式', { entries: { '室外:大門': { ...DOOR, handover: 'after_repair' } } }, '附件三「室外 大門」是修繕後點交，請在備註填修繕方式'],
    ['選其他要寫是誰', { entries: { '室外:大門': { ...DOOR, damage: 'other' } } }, '附件三「室外 大門」請填其他的損壞責任歸屬'],
    ['自己加的項目要有名稱', { extras: [{ ...DOOR, item: '' }] }, '附件三「其他」第 1 列請填設備或設施'],
    ['其他聯絡方式要填', { contact: 'other' }, '附件三請填其他修繕聯絡方式'],
  ])('%s', (_name, over, message) => {
    expect(repairAnnexIssues({ ...FILLED, ...over })).toEqual([message]);
  });
});

describe('簽署欄的日期句', () => {
  it('電子簽署以完成日為準；紙本簽署印官方的空白日期', () => {
    expect(repairAnnexSigningDateLine('online')).toBe('中華民國　簽署日期以電子簽署完成日為準');
    expect(repairAnnexSigningDateLine('paper')).toBe('中華民國＿年＿月＿日');
  });
});

describe('範本 v5 的簽約日（#1315）', () => {
  it('線上：本文與簽署欄寫租賃雙方完成電子簽署之日，差異登記在 REPAIR_ANNEX_DEVIATIONS', () => {
    const doc = renderRepairAnnex(blankRepairAnnex(), { ...PARTIES, contractDate: '2026-12-20', contractDatePrint: { kind: 'electronic' } });
    const official = canonical(OFFICIAL_REPAIR.body);
    expect(canonical(doc.body.replace('第十條第二項', '第條第項'))).toBe(withDeviations(official, '附件三本文（範本 v5 起，線上簽署）', REPAIR_ANNEX_DEVIATIONS));
    expect(canonical(doc.signingDateLine!)).toBe(withDeviations('中華民國＿年＿月＿日', '附件三簽署欄（範本 v5 起，線上簽署）', REPAIR_ANNEX_DEVIATIONS));
  });

  it('紙本：本文與簽署欄印契約書的立約日', () => {
    const doc = renderRepairAnnex(blankRepairAnnex(), { ...PARTIES, contractDate: '2026-12-20', contractDatePrint: { kind: 'date', date: '2026-12-20' } });
    expect(doc.body).toContain('並於民國115年12月20日簽訂');
    expect(doc.signingDateLine).toBe('中華民國115年12月20日');
  });

  it('v4 以下不給簽約日：輸出和之前相同，沒有簽署欄的日期句', () => {
    expect(renderRepairAnnex(FILLED, { ...PARTIES, contractDate: '2026-12-20' })).not.toHaveProperty('signingDateLine');
    expect(renderRepairAnnex(FILLED, { ...PARTIES, contractDate: '2026-12-20', contractDatePrint: null })).toEqual(renderRepairAnnex(FILLED, { ...PARTIES, contractDate: '2026-12-20' }));
  });
});
