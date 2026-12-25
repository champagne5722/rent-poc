import { describe, expect, it } from 'vitest';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import {
  CONDITION_ANNEX_DEVIATIONS,
  blankConditionAnnex,
  conditionAnnexFromEquipment,
  conditionAnnexIssues,
  renderConditionAnnex,
  type ConditionAnnex,
} from './index';
import { OFFICIAL_CONDITION_ITEMS } from './official.fixture';

// 附件一「租賃標的現況確認書」（#862、ADR-0112 決議 5）。

const contentOf = (annex: ConditionAnnex, no: number) => renderConditionAnnex(annex)[no - 1].content;

/** 每一項都填完的附件一。 */
const FILLED: ConditionAnnex = {
  version: 1,
  filledOn: '2026-12-18',
  choices: {
    unregistered: 'no', partition: 'yes', smokeAlarm: 'yes', fireEquipment: 'no', fireInspection: 'no', leak: 'no',
    radiationTest: 'no', chlorideTest: 'no', deathDuring: 'no', deathBefore: 'unknown', water: 'yes', bylaws: 'yes',
    bylawsAttached: 'yes', committee: 'yes', managementFee: 'monthly', parkingFee: 'monthly', arrears: 'no', 'equipment:冷氣': 'on',
  },
  values: { buildingType: '公寓', rooms: '2', halls: '1', baths: '1', managementFeeMonthly: '1,200', parkingFeeMonthly: '500', 'equipment:冷氣': '2' },
};

describe('條文對得回官方原文', () => {
  it('項次是 1 到 12，空白表單的內容與備註逐字相同，差異都有登記', () => {
    const rows = renderConditionAnnex(blankConditionAnnex());
    expect(rows.map((r) => r.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const official of OFFICIAL_CONDITION_ITEMS) {
      const row = rows[official.no - 1];
      expect(canonical(row.content), `第 ${official.no} 項內容`).toBe(canonical(official.content));
      expect(canonical(row.remark), `第 ${official.no} 項備註`).toBe(
        withDeviations(official.remark, `附件一第 ${official.no} 項備註`, CONDITION_ANNEX_DEVIATIONS),
      );
    }
  });
});

describe('填寫', () => {
  it('選中的勾選框印實心，填寫處印值', () => {
    expect(contentOf(FILLED, 2)).toBe('建物型態：公寓。\n建物現況格局：2房（間、室）1廳1衛■有□無隔間。');
    expect(contentOf(FILLED, 9)).toContain('供水及排水■是□否正常');
  });

  it('附屬設備由包租契約的設備清單帶入，官方沒有的項目寫在其他', () => {
    const content = contentOf(conditionAnnexFromEquipment([{ name: '冷氣', quantity: 2 }, { name: '空氣清淨機', quantity: 1 }]), 12);
    expect(content).toContain('■冷氣2臺');
    expect(content).toContain('□電視＿＿＿臺');
    expect(content).toContain('■其他空氣清淨機×1。');
  });

  it('值不在包租公告的選項內就當沒選：畫面與 PDF 印空白勾選框，送簽前列為缺漏（#1319）', () => {
    // 「承租人負責維修」是轉租公告才有的選項
    const annex: ConditionAnnex = { ...FILLED, choices: { ...FILLED.choices, water: 'no', waterRepair: 'lessee', leak: 'maybe' } };
    expect(contentOf(annex, 9)).toContain('由□出租人□包租業負責維修');
    expect(contentOf(annex, 5)).toContain('□有□無滲漏水之情形');
    expect(conditionAnnexIssues(annex)).toEqual(['現況確認書第 5 項請選有無滲漏水', '現況確認書第 9 項請選由誰負責維修']);
  });

  it('不認得的鍵與不是文字的值不印，也不拋出例外', () => {
    const broken = { version: 1, filledOn: 3, choices: { leak: 5, x: 'y' }, values: null } as unknown as ConditionAnnex;
    expect(renderConditionAnnex(broken)).toEqual(renderConditionAnnex(blankConditionAnnex()));
    expect(renderConditionAnnex(undefined)).toEqual(renderConditionAnnex(blankConditionAnnex()));
  });
});

describe('缺欄位', () => {
  it('填完沒有問題', () => {
    expect(conditionAnnexIssues(FILLED)).toEqual([]);
  });

  it('空白表單列出每一個必填的項目', () => {
    const issues = conditionAnnexIssues(blankConditionAnnex());
    expect(issues).toContain('現況確認書請填填表日期');
    for (const no of [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]) {
      expect(issues.some((m) => m.startsWith(`現況確認書第 ${no} 項`)), `第 ${no} 項`).toBe(true);
    }
  });

  it.each([
    ['有滲漏水要寫位置與處理方式', { leak: 'yes' }, ['現況確認書第 5 項請填滲漏水處', '現況確認書第 5 項請選滲漏水的處理方式']],
    ['做過輻射檢測要寫結果', { radiationTest: 'yes' }, ['現況確認書第 6 項請選輻射檢測是否異常']],
    ['輻射異常要寫處理方式', { radiationTest: 'yes', radiationAbnormal: 'yes' }, ['現況確認書第 6 項請選輻射異常的處理方式']],
    ['做過氯離子檢測要寫結果', { chlorideTest: 'yes' }, ['現況確認書第 7 項請填氯離子檢測結果']],
    ['供水不正常要選誰負責維修', { water: 'no' }, ['現況確認書第 9 項請選由誰負責維修']],
    ['積欠管理費要寫金額', { arrears: 'yes' }, ['現況確認書第 11 項請填積欠的管理費金額']],
    ['有未登記的部分要選位置', { unregistered: 'yes' }, ['現況確認書第 1 項請選未登記部分的位置並填面積']],
  ])('%s', (_name, choices, expected) => {
    expect(conditionAnnexIssues({ ...FILLED, choices: { ...FILLED.choices, ...choices } as Record<string, string> })).toEqual(expected);
  });

  it('選了管理費的繳納方式卻沒填金額', () => {
    const values = { ...FILLED.values, managementFeeMonthly: '' };
    expect(conditionAnnexIssues({ ...FILLED, values })).toEqual(['現況確認書第 11 項請填租賃住宅管理費的金額']);
  });
});

describe('附件一簽署欄的日期句', () => {
  it('電子簽署以完成日為準；紙本簽署印官方的空白日期', async () => {
    const { conditionAnnexSigningDateLine } = await import('./index');
    expect(conditionAnnexSigningDateLine('online')).toBe('簽章日期：以電子簽署完成日為準');
    expect(conditionAnnexSigningDateLine('paper')).toBe('簽章日期：＿年＿月＿日');
  });
});
