import { describe, expect, it } from 'vitest';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import { blankConditionAnnex, conditionAnnexDateLine, conditionAnnexIssueList, conditionAnnexIssues, conditionAnnexSigningDateLine, renderConditionAnnex, subleaseConditionAnnexOf, type ConditionAnnex } from './index';
import { OFFICIAL_CONDITION_ITEMS } from './official.fixture';
import {
  CONDITION_ANNEX_VARIANT_DIFFERENCES,
  SUBLEASE_CONDITION_ANNEX_DEVIATIONS,
  SUBLEASE_CONDITION_ANNEX_SIGNERS,
  SUBLEASE_CONDITION_ANNEX_V4_DEVIATIONS,
} from './sublease';
import {
  OFFICIAL_SUBLEASE_CONDITION_DATE_LINE,
  OFFICIAL_SUBLEASE_CONDITION_ITEMS,
  OFFICIAL_SUBLEASE_CONDITION_SIGNERS,
  OFFICIAL_SUBLEASE_CONDITION_SIGNING_DATE,
} from './sublease-official.fixture';

// 住宅轉租契約書附件一「租賃標的現況確認書」（#1318）。接縫是 master-lease-annex 的公開函式，變體是 sublease。

const rows = (annex?: ConditionAnnex) => renderConditionAnnex(annex, 'sublease');

describe('轉租附件一對得回轉租公告的原文', () => {
  it('12 項的內容與備註逐字相同；不同的地方都登記在差異清單，沒登記的差異讓測試失敗', () => {
    const rendered = rows(blankConditionAnnex());
    expect(rendered.map((r) => r.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const official of OFFICIAL_SUBLEASE_CONDITION_ITEMS) {
      const row = rendered[official.no - 1];
      expect(canonical(row.content), `第 ${official.no} 項內容`).toBe(withDeviations(official.content, `附件一第 ${official.no} 項內容`, SUBLEASE_CONDITION_ANNEX_DEVIATIONS));
      expect(canonical(row.remark), `第 ${official.no} 項備註`).toBe(withDeviations(official.remark, `附件一第 ${official.no} 項備註`, SUBLEASE_CONDITION_ANNEX_DEVIATIONS));
    }
  });

  it('第 4 項備註：v5 起印公告原文「住宅所有權人」；範本 v4 已凍結，保留原本的「住宅場所管理權人」（#1319、ADR-0005）', () => {
    const official = OFFICIAL_SUBLEASE_CONDITION_ITEMS[3].remark;
    expect(official).toContain('住宅所有權人');
    expect(canonical(rows()[3].remark)).toBe(canonical(official));
    expect(SUBLEASE_CONDITION_ANNEX_DEVIATIONS.some((d) => d.where === '附件一第 4 項備註')).toBe(false);

    const v4 = renderConditionAnnex(blankConditionAnnex(), 'sublease_v4');
    expect(canonical(v4[3].remark)).toBe(withDeviations(official, '附件一第 4 項備註', SUBLEASE_CONDITION_ANNEX_V4_DEVIATIONS));
    expect(v4[3].remark).toContain('住宅場所管理權人');
    // 其他文字 v4 和 v5 相同
    const others = (list: ReturnType<typeof rows>) => list.map((r) => (r.no === 4 ? { ...r, remark: '' } : r));
    expect(others(v4)).toEqual(others(rows()));
  });

  it('表頭與簽章欄照公告：包租業、租賃住宅管理人員、承租人三方', () => {
    expect(canonical(conditionAnnexDateLine(blankConditionAnnex(), 'sublease'))).toBe(canonical(OFFICIAL_SUBLEASE_CONDITION_DATE_LINE));
    expect(SUBLEASE_CONDITION_ANNEX_SIGNERS).toEqual(OFFICIAL_SUBLEASE_CONDITION_SIGNERS);
    // 紙本印公告的簽章日期；線上的寫法是登記的差異
    expect(canonical(conditionAnnexSigningDateLine('paper'))).toBe(canonical(OFFICIAL_SUBLEASE_CONDITION_SIGNING_DATE));
    const online = SUBLEASE_CONDITION_ANNEX_DEVIATIONS.find((d) => d.where === '附件一簽署欄（線上簽署）')!;
    expect(canonical(online.official)).toBe(canonical(OFFICIAL_SUBLEASE_CONDITION_SIGNING_DATE));
    expect(conditionAnnexSigningDateLine('online')).toBe(online.ours);
  });

  it('差異清單的每一條都對得到官方原文（清單過期時失敗）', () => {
    for (const d of SUBLEASE_CONDITION_ANNEX_DEVIATIONS) {
      const no = Number(/第 (\d+) 項/.exec(d.where)?.[1]);
      if (!no) continue;
      const official = OFFICIAL_SUBLEASE_CONDITION_ITEMS[no - 1];
      expect(canonical(d.where.endsWith('內容') ? official.content : official.remark), d.where).toContain(canonical(d.official));
    }
  });
});

describe('包租與轉租兩份公告附件一的差異', () => {
  it('包租公告的原文套用差異清單之後，就是轉租公告的原文；沒列出的差異讓測試失敗', () => {
    for (const master of OFFICIAL_CONDITION_ITEMS) {
      const sublease = OFFICIAL_SUBLEASE_CONDITION_ITEMS[master.no - 1];
      for (const part of ['content', 'remark'] as const) {
        const applied = CONDITION_ANNEX_VARIANT_DIFFERENCES.filter((d) => d.no === master.no && d.part === part).reduce((text, d) => {
          expect(text, `第 ${master.no} 項${part}：差異「${d.masterLease}」`).toContain(canonical(d.masterLease));
          return text.replace(canonical(d.masterLease), canonical(d.sublease));
        }, canonical(master[part]));
        expect(applied, `第 ${master.no} 項 ${part}`).toBe(canonical(sublease[part]));
      }
    }
  });

  it('畫面與 PDF 依變體印各自的文字：第 9 項包租是出租人與包租業，轉租是包租業與承租人', () => {
    expect(renderConditionAnnex(blankConditionAnnex())[8].content).toContain('由□出租人□包租業負責維修');
    expect(rows()[8].content).toContain('由□包租業□承租人負責維修');
    expect(rows()[4].content).toContain('□由包租業修繕後交屋。');
  });
});

/** 轉租每一項都填完。 */
const FILLED: ConditionAnnex = {
  version: 1,
  filledOn: '2026-12-24',
  choices: {
    unregistered: 'no', partition: 'yes', smokeAlarm: 'yes', fireEquipment: 'no', fireInspection: 'no', leak: 'no',
    radiationTest: 'no', chlorideTest: 'no', deathDuring: 'no', deathBefore: 'none', water: 'no', waterRepair: 'lessee', bylaws: 'no',
    committee: 'no', arrears: 'no',
  },
  values: { buildingType: '公寓', rooms: '2', halls: '1', baths: '1' },
};

describe('轉租附件一的缺漏', () => {
  it('填完沒有問題；空白表單列出每一項', () => {
    expect(conditionAnnexIssues(FILLED, 'sublease')).toEqual([]);
    const issues = conditionAnnexIssues(blankConditionAnnex(), 'sublease');
    for (const no of [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]) expect(issues.some((m) => m.startsWith(`現況確認書第 ${no} 項`)), `第 ${no} 項`).toBe(true);
  });

  it('選了這份公告沒有的選項（包租的「出租人負責維修」）視為沒選', () => {
    const annex = { ...FILLED, choices: { ...FILLED.choices, waterRepair: 'lessor' } };
    expect(conditionAnnexIssues(annex, 'sublease')).toEqual(['現況確認書第 9 項請選由誰負責維修']);
    expect(rows(annex)[8].content).toContain('由□包租業□承租人負責維修');
  });
});

describe('包租契約已填的現況帶入轉租', () => {
  const master: ConditionAnnex = {
    version: 1,
    filledOn: '2026-01-02',
    choices: {
      ...FILLED.choices,
      leak: 'yes', leakHandling: 'repair', radiationTest: 'yes', radiationAbnormal: 'yes', radiationHandling: 'as_is',
      waterRepair: 'lessor', 'equipment:電視': 'on',
    },
    values: { ...FILLED.values, leakPlace: '浴室天花板', 'equipment:電視': '1' },
  };

  it('帶入屋況的事實；誰修繕、誰維修是包租的雙方約定，不帶入；填表日期空白', () => {
    const annex = subleaseConditionAnnexOf(master, [{ name: '冷氣', quantity: 2 }]);
    expect(annex.filledOn).toBe('');
    expect(annex.choices).toMatchObject({ unregistered: 'no', leak: 'yes', radiationTest: 'yes', radiationAbnormal: 'yes', deathBefore: 'none' });
    expect(annex.values).toMatchObject({ buildingType: '公寓', leakPlace: '浴室天花板' });
    expect(annex.choices.leakHandling).toBeUndefined();
    expect(annex.choices.radiationHandling).toBeUndefined();
    expect(annex.choices.waterRepair).toBeUndefined();
  });

  it('第 12 項附屬設備照轉租契約自己的設備清單，和條文列的設備一致', () => {
    const content = rows(subleaseConditionAnnexOf(master, [{ name: '冷氣', quantity: 2 }]))[11].content;
    expect(content).toContain('■冷氣2臺');
    expect(content).toContain('□電視＿＿＿臺');
  });

  it('包租契約沒有附件一時，只帶入設備', () => {
    const annex = subleaseConditionAnnexOf(undefined, [{ name: '冷氣', quantity: 2 }]);
    expect(annex.choices).toEqual({ 'equipment:冷氣': 'on' });
  });
});

describe('缺漏清單的穩定代碼（給畫面對照）', () => {
  it('每一項有代碼、項次與給人看的文字；文字和送簽前還差的同一句', () => {
    const list = conditionAnnexIssueList(blankConditionAnnex(), 'sublease');
    expect(list.map((i) => i.message)).toEqual(conditionAnnexIssues(blankConditionAnnex(), 'sublease'));
    expect(list[0]).toEqual({ code: 'condition_annex.filled_on', item: null, message: '現況確認書請填填表日期' });
    expect(list).toContainEqual({ code: 'condition_annex.item9.water', item: 9, message: '現況確認書第 9 項請選供水及排水是否正常' });
    expect(new Set(list.map((i) => i.code)).size).toBe(list.length);
  });

  it('條件式的項目：選了「有滲漏水」才要求位置與處理方式', () => {
    const codes = conditionAnnexIssueList({ ...FILLED, choices: { ...FILLED.choices, leak: 'yes' } }, 'sublease').map((i) => i.code);
    expect(codes).toEqual(['condition_annex.item5.leak_place', 'condition_annex.item5.leak_handling']);
  });
});
