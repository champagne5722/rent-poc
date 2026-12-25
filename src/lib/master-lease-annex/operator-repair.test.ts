import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import {
  OPERATOR_REPAIR_DEVIATIONS,
  REPAIR_ANNEX_VARIANT_DIFFERENCES,
  blankOperatorRepairAnnex,
  operatorRepairAnnexFromMaster,
  operatorRepairAnnexInputError,
  operatorRepairAnnexIssueList,
  operatorRepairAnnexIssues,
  renderOperatorRepairAnnex,
  type OperatorRepairAnnex,
  type OperatorRepairEntry,
} from './operator-repair';
import { OFFICIAL_OPERATOR_REPAIR } from './operator-repair-official.fixture';
import { OFFICIAL_REPAIR } from './repair-official.fixture';
import type { RepairAnnex } from './types';

// 住宅轉租契約書附件三「包租業負責修繕項目及範圍確認書」（#1319，範本 v5 起）。

const PARTIES = { operatorName: '', lesseeName: '', signingMethod: 'paper' as const };
const DOOR = { quantity: '1', handover: 'as_is', repair: 'yes' } as const;
const FILLED: OperatorRepairAnnex = { version: 1, entries: { '室外:大門': DOOR }, extras: [], contact: 'clause', contactNote: '' };

describe('測試用的官方原文和 repo 保存的公告全文相同', () => {
  const file = fs.readFileSync(path.join(process.cwd(), 'docs/research/asset-mgmt-platform/legal-sources/sublease-notice-text.md'), 'utf8');
  // 公告全文的附件三從「附件三」單獨一行開始，到檔案結尾
  const annex = canonical(file.slice(file.search(/^附件三$/m)));

  it('標題、本文、受文者、簽章、欄名、附註逐字都在公告全文的附件三', () => {
    const o = OFFICIAL_OPERATOR_REPAIR;
    for (const text of [`${o.number}${o.title}${o.body}${o.addressee.join('')}${o.signer}${o.signingDate}`, o.scheduleTitle, o.columns.join(''), o.notes.join('')]) {
      expect(annex, text).toContain(canonical(text));
    }
  });

  it('明細表的設備與順序逐列都在公告全文，每一列都是「點交狀態兩格、修繕責任有無兩格」', () => {
    const rows = [...annex.matchAll(/([^□]+)□現狀□修繕後點交□有□無/g)].map((m) => m[1]);
    const items = Object.values(OFFICIAL_OPERATOR_REPAIR.items).flat().filter((item) => item !== '');
    expect(rows).toHaveLength(items.length);
    // 公告全文是 PDF 轉出的文字，區域名稱會夾在列的前面，所以比對結尾
    items.forEach((item, i) => expect(rows[i].endsWith(item), `第 ${i + 1} 列 ${rows[i]}`).toBe(true));
  });
});

describe('附件三的文字對得回公告原文', () => {
  const paper = renderOperatorRepairAnnex(blankOperatorRepairAnnex(), PARTIES);
  const online = renderOperatorRepairAnnex(blankOperatorRepairAnnex(), { ...PARTIES, signingMethod: 'online' });
  const O = OFFICIAL_OPERATOR_REPAIR;

  it('紙本：標題、本文、受文者、簽署日期、欄名與附註逐字相同，不同的地方只有登記的', () => {
    expect([paper.number, paper.title]).toEqual([O.number, O.title]);
    expect(canonical(paper.body)).toBe(withDeviations(O.body, '附件三本文', OPERATOR_REPAIR_DEVIATIONS));
    expect(paper.addressee).toEqual(O.addressee);
    expect(canonical(paper.signingDateLine)).toBe(canonical(O.signingDate));
    expect(paper.scheduleTitle).toBe(O.scheduleTitle);
    // 第一欄「區域」是平台加的，登記在差異清單
    expect(paper.columns).toEqual(['區域', ...O.columns]);
    expect(paper.notes.map((n, i) => canonical(n) === withDeviations(O.notes[i], `附件三附註 ${i + 1}`, OPERATOR_REPAIR_DEVIATIONS))).toEqual([true, true, true, true, true]);
  });

  it('線上：只多了兩處日期的差異', () => {
    const body = withDeviations(withDeviations(O.body, '附件三本文', OPERATOR_REPAIR_DEVIATIONS), '附件三本文（線上簽署）', OPERATOR_REPAIR_DEVIATIONS);
    expect(canonical(online.body)).toBe(body);
    expect(canonical(online.signingDateLine)).toBe(withDeviations(O.signingDate, '附件三簽署欄（線上簽署）', OPERATOR_REPAIR_DEVIATIONS));
    expect({ ...online, body: '', signingDateLine: '' }).toEqual({ ...paper, body: '', signingDateLine: '' });
  });

  it('每一個區域的設備與順序都和公告相同，勾選框逐字相同', () => {
    const official = Object.entries(O.items).flatMap(([area, items]) => items.map((item) => [area, item]));
    expect(paper.rows.map((r) => [r[0], canonical(r[1])])).toEqual(official);
    for (const row of paper.rows) {
      expect(canonical(row[2])).toBe(O.handover);
      expect(canonical(row[3])).toBe(O.responsibility);
      expect(row[4]).toBe('');
    }
  });

  it('差異清單沒有重複，也沒有和公告相同的列', () => {
    for (const d of OPERATOR_REPAIR_DEVIATIONS) expect(canonical(d.ours), d.where).not.toBe(canonical(d.official));
    expect(new Set(OPERATOR_REPAIR_DEVIATIONS.map((d) => `${d.where}/${d.official}`)).size).toBe(OPERATOR_REPAIR_DEVIATIONS.length);
  });
});

describe('包租與轉租兩份公告附件三的差異（驗收條件 2）', () => {
  it('包租附件三的受文者與簽署欄稱謂，和 repo 保存的公告全文相同', () => {
    const file = fs.readFileSync(path.join(process.cwd(), 'docs/research/asset-mgmt-platform/legal-sources/master-lease-notice-text.md'), 'utf8');
    const annex = canonical(file.slice(file.search(/^附件三$/m)));
    expect(annex).toContain(canonical(`${OFFICIAL_REPAIR.addressee.join('')}${OFFICIAL_REPAIR.signer}中華民國`));
  });

  it('包租公告的原文套用差異清單之後，就是轉租公告的原文；沒列出的差異讓測試失敗', () => {
    const M = OFFICIAL_REPAIR;
    const S = OFFICIAL_OPERATOR_REPAIR;
    const parts: [string, string, string][] = [
      ['標題', M.title, S.title],
      ['本文', M.body, S.body],
      // 受文者，與簽署欄的稱謂。「簽章」是清單的說明文字，不是公告原文
      ['受文者與簽章', `${M.addressee.join('')}，${M.signer}簽章`, `${S.addressee.join('')}，${S.signer.replace('＿(簽章)', '')}簽章`],
      ['明細表標題', M.scheduleTitle, S.scheduleTitle],
      ['明細表欄位', M.columns.join('｜'), S.columns.join('｜')],
      ['設備', JSON.stringify(M.items), JSON.stringify(S.items)],
      ['點交狀態', M.handover, S.handover],
      ['修繕責任', M.payer, S.responsibility],
      ['附註', M.notes.join(''), S.notes.join('')],
    ];
    for (const [part, master, sublease] of parts) {
      const applied = REPAIR_ANNEX_VARIANT_DIFFERENCES.filter((d) => d.part === part).reduce((text, d) => {
        expect(text, `${part}：差異「${d.masterLease}」`).toContain(canonical(d.masterLease));
        return text.replace(canonical(d.masterLease), canonical(d.sublease));
      }, canonical(master));
      expect(applied, part).toBe(canonical(sublease));
    }
    expect([...new Set(REPAIR_ANNEX_VARIANT_DIFFERENCES.map((d) => d.part))].filter((p) => !parts.some(([name]) => name === p))).toEqual([]);
  });
});

describe('填寫', () => {
  it('印出數量、點交狀態、修繕責任、備註、當事人與聯絡方式', () => {
    const doc = renderOperatorRepairAnnex(
      { ...FILLED, entries: { '室外:大門': { ...DOOR, note: '電子鎖' }, '室外:門鈴': { handover: 'after_repair', repair: 'no', note: '更換按鈕' } }, contact: 'other', contactNote: '客服專線' },
      { operatorName: '安居包租股份有限公司', lesseeName: '李小華', signingMethod: 'online' },
    );
    expect(doc.body).toContain('包租業安居包租股份有限公司將住宅出租予承租人李小華，');
    expect(doc.rows[0]).toEqual(['室外', '大門×1', '■現狀\n□修繕後點交', '■有\n□無', '電子鎖']);
    expect(doc.rows[2]).toEqual(['室外', '門鈴', '□現狀\n■修繕後點交', '□有\n■無', '更換按鈕']);
    expect(doc.notes[4]).toContain('□同本契約第二十四條包租業基本資料。');
    expect(doc.notes[4]).toContain('■其他聯絡方式：（如有，請另行填載）客服專線。');
  });

  it('自己加的設備印在「其他」區域，不足三列補空白列', () => {
    const rows = renderOperatorRepairAnnex({ ...FILLED, extras: [{ ...DOOR, item: '熱水器' }] }, PARTIES).rows.filter((r) => r[0] === '其他');
    expect(rows.map((r) => r[1])).toEqual(['熱水器×1', '', '']);
  });

  it('形狀不對的資料當成沒填，不拋出例外', () => {
    const broken = { entries: { '室外:大門': 3, x: {} }, extras: 'a', contact: 5 } as unknown as OperatorRepairAnnex;
    expect(renderOperatorRepairAnnex(broken, PARTIES)).toEqual(renderOperatorRepairAnnex(blankOperatorRepairAnnex(), PARTIES));
  });
});

describe('送簽前的缺漏', () => {
  it('填完沒有問題', () => expect(operatorRepairAnnexIssues(FILLED)).toEqual([]));

  it('空白時要求至少一項與聯絡方式', () => {
    expect(operatorRepairAnnexIssues(undefined)).toEqual(['附件三請至少填一項設備或設施', '附件三請選修繕聯絡方式']);
  });

  it.each<[string, Partial<OperatorRepairAnnex>, { code: string; row: string | null; message: string }]>([
    ['沒選點交狀態', { entries: { '室外:大門': { ...DOOR, handover: null } } }, { code: 'operator_repair_annex.handover', row: '室外:大門', message: '附件三「室外 大門」請選點交狀態' }],
    ['沒選修繕責任', { entries: { '室外:大門': { ...DOOR, repair: null } } }, { code: 'operator_repair_annex.repair', row: '室外:大門', message: '附件三「室外 大門」請選租賃期間損壞之修繕責任' }],
    ['修繕後點交要寫方式', { entries: { '室外:大門': { ...DOOR, handover: 'after_repair' } } }, { code: 'operator_repair_annex.repair_method', row: '室外:大門', message: '附件三「室外 大門」是修繕後點交，請在備註填修繕方式' }],
    ['自己加的項目要有名稱', { extras: [{ ...DOOR, item: ' ' }] }, { code: 'operator_repair_annex.item', row: 'extras:0', message: '附件三「其他」第 1 列請填設備或設施' }],
    ['其他聯絡方式要填', { contact: 'other' }, { code: 'operator_repair_annex.contact_note', row: null, message: '附件三請填其他修繕聯絡方式' }],
  ])('%s：代碼、位置與說明', (_name, over, issue) => {
    expect(operatorRepairAnnexIssueList({ ...FILLED, ...over })).toEqual([issue]);
    expect(operatorRepairAnnexIssues({ ...FILLED, ...over })).toEqual([issue.message]);
  });
});

// 各區的「其他」與自己加的列（#1316）：填了任何一格，就要寫明是什麼設備
const OTHER_AREAS = ['室外', '客餐廳及臥室', '廚房及衛浴設備等'] as const;

describe('「其他」要寫明是什麼設備', () => {
  const nameless = (annex: Partial<OperatorRepairAnnex>) => operatorRepairAnnexIssueList({ ...FILLED, ...annex }).filter((i) => ['operator_repair_annex.other_item', 'operator_repair_annex.item'].includes(i.code));

  describe.each(OTHER_AREAS)('%s', (area) => {
    const key = `${area}:其他`;
    it.each<[string, OperatorRepairEntry]>([
      ['只填數量', { quantity: '1' }],
      ['只選點交狀態', { handover: 'as_is' }],
      ['只選修繕責任', { repair: 'no' }],
      ['除了備註都填了，備註只有空白', { ...DOOR, note: ' ' }],
    ])('%s：列為缺漏，寫明是哪一區', (_name, entry) => {
      expect(nameless({ entries: { [key]: entry } })).toEqual([{ code: 'operator_repair_annex.other_item', row: key, message: `附件三「${area} 其他」請在備註寫明是什麼設備或設施` }]);
    });

    it('整列空白不列；備註寫了設備名稱也不列', () => {
      for (const entry of [{}, { quantity: '', handover: null, repair: null, note: '' }]) expect(operatorRepairAnnexIssueList({ ...FILLED, entries: { '室外:大門': DOOR, [key]: entry } })).toEqual([]);
      expect(operatorRepairAnnexIssueList({ ...FILLED, entries: { [key]: { ...DOOR, note: '曬衣架' } } })).toEqual([]);
    });
  });

  it.each<[string, OperatorRepairEntry]>([
    ['只填數量', { quantity: '1' }],
    ['只選點交狀態', { handover: 'as_is' }],
    ['只選修繕責任', { repair: 'no' }],
    ['只填備註', { note: '曬衣架' }],
  ])('自己加的列%s：列為缺漏，寫明是第幾列', (_name, entry) => {
    expect(nameless({ extras: [{ item: '熱水器', ...DOOR }, { item: '', ...entry }] })).toEqual([{ code: 'operator_repair_annex.item', row: 'extras:1', message: '附件三「其他」第 2 列請填設備或設施' }]);
  });

  it('自己加的列整列空白不列', () => expect(operatorRepairAnnexIssueList({ ...FILLED, extras: [{ item: '' }] })).toEqual([]));

  it('有名稱的設備沒寫備註不列', () => expect(nameless({ entries: { '室外:門鈴': { quantity: '1' } } })).toEqual([]));

  it('從包租帶入「其他」的數量與點交狀態、沒帶備註時，要業者再寫明', () => {
    const carried = operatorRepairAnnexFromMaster({ version: 1, entries: { '室外:其他': { quantity: '1', handover: 'as_is', note: '曬衣架' } }, extras: [], contact: null, contactNote: '' });
    expect(nameless(carried).map((i) => i.row)).toEqual(['室外:其他']);
  });
});

describe('存草稿的格式與長度', () => {
  it('沒有帶、空白與填好的都收下', () => {
    for (const value of [undefined, blankOperatorRepairAnnex(), FILLED]) expect(operatorRepairAnnexInputError(value)).toBeNull();
  });

  it.each<[string, unknown, string]>([
    ['不是物件', 'x', '附件三的格式不正確'],
    ['沒有版本', { ...FILLED, version: undefined }, '附件三的格式不正確'],
    ['設備不是物件', { ...FILLED, entries: [] }, '附件三的格式不正確'],
    ['公告沒有的設備', { ...FILLED, entries: { '室外:泳池': DOOR } }, '附件三有不認得的設備'],
    ['點交狀態不認得', { ...FILLED, entries: { '室外:大門': { ...DOOR, handover: 'new' } } }, '附件三的點交狀態不正確'],
    ['修繕責任不認得（包租附件三的值）', { ...FILLED, entries: { '室外:大門': { ...DOOR, repair: 'lessor' } } }, '附件三的修繕責任不正確'],
    ['包租附件三的欄位', { ...FILLED, entries: { '室外:大門': { ...DOOR, cost: 'lessor' } } }, '附件三的明細有不認得的欄位'],
    ['備註太長', { ...FILLED, entries: { '室外:大門': { ...DOOR, note: '字'.repeat(201) } } }, '附件三的備註不得超過 200 字'],
    ['自己加的設備沒有名稱欄', { ...FILLED, extras: [DOOR] }, '附件三的設備名稱格式不正確'],
    ['自己加的設備過多', { ...FILLED, extras: Array.from({ length: 51 }, () => ({ ...DOOR, item: '燈' })) }, '附件三自己加的設備過多'],
    ['聯絡方式不認得', { ...FILLED, contact: 'phone' }, '附件三的修繕聯絡方式不正確'],
    ['聯絡方式說明太長', { ...FILLED, contactNote: '字'.repeat(201) }, '附件三的修繕聯絡方式說明不得超過 200 字'],
  ])('%s', (_name, value, message) => expect(operatorRepairAnnexInputError(value)).toBe(message));
});

describe('包租附件三已填的設備帶入轉租', () => {
  const MASTER: RepairAnnex = {
    version: 1,
    entries: {
      '室外:大門': { quantity: '1', handover: 'as_is', damage: 'operator', cost: 'lessor', note: '屋主自費換過' },
      '室外:門鈴': { damage: 'lessor', cost: 'lessor' },
      '客餐廳及臥室:紗門': { quantity: ' 2 ', handover: 'after_repair', damage: 'other', damageOther: '管委會', cost: 'other', costOther: '管委會' },
    },
    extras: [{ item: '熱水器', quantity: '1', handover: 'as_is', damage: 'operator', cost: 'lessor' }],
    contact: 'other',
    contactNote: '屋主電話',
  };

  it('帶入設備、數量與點交狀態；責任、費用、備註與聯絡方式都不帶', () => {
    expect(operatorRepairAnnexFromMaster(MASTER)).toEqual({
      version: 1,
      entries: { '室外:大門': { quantity: '1', handover: 'as_is' }, '客餐廳及臥室:紗門': { quantity: '2', handover: 'after_repair' } },
      extras: [{ item: '熱水器', quantity: '1', handover: 'as_is' }],
      contact: null,
      contactNote: '',
    });
  });

  it('帶入之後每一列都還要選修繕責任，送簽前列得出來', () => {
    expect(operatorRepairAnnexIssueList(operatorRepairAnnexFromMaster(MASTER)).filter((i) => i.code === 'operator_repair_annex.repair').map((i) => i.row)).toEqual(['室外:大門', '客餐廳及臥室:紗門', 'extras:0']);
  });

  it('包租沒有附件三或形狀不對時是空白的附件三', () => {
    expect(operatorRepairAnnexFromMaster(undefined)).toEqual(blankOperatorRepairAnnex());
    expect(operatorRepairAnnexFromMaster({ entries: 'x', extras: 3 } as unknown as RepairAnnex)).toEqual(blankOperatorRepairAnnex());
  });
});
