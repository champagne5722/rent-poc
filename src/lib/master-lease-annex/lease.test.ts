import { describe, expect, it } from 'vitest';
import { FILLED_LEASE_CONDITION_ANNEX } from '../lease-notice/annex-fixtures';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import {
  blankConditionAnnex,
  conditionAnnexDateLine,
  conditionAnnexIssueList,
  conditionAnnexIssues,
  conditionAnnexSigningDateLine,
  leaseConditionAnnexOf,
  renderConditionAnnex,
  type ConditionAnnex,
} from './index';
import {
  LEASE_CONDITION_ANNEX_DEVIATIONS,
  LEASE_CONDITION_ANNEX_DIFFERENCES,
  LEASE_CONDITION_ANNEX_PLATFORM_DIFFERENCES,
  LEASE_CONDITION_ANNEX_SIGNERS,
} from './lease';
import { CONDITION_ANNEX_ITEMS } from './definition';
import {
  OFFICIAL_LEASE_CONDITION_DATE_LINE,
  OFFICIAL_LEASE_CONDITION_ITEMS,
  OFFICIAL_LEASE_CONDITION_SIGNERS,
  OFFICIAL_LEASE_CONDITION_SIGNING_DATE,
} from './lease-official.fixture';
import { OFFICIAL_CONDITION_ITEMS } from './official.fixture';

// 住宅租賃契約書附件一「租賃標的現況確認書」（#1338）。接縫是 master-lease-annex 的公開函式，變體是 lease。

const rows = (annex?: ConditionAnnex) => renderConditionAnnex(annex, 'lease');
const codes = (annex: ConditionAnnex) => conditionAnnexIssueList(annex, 'lease').map((i) => i.code);
const withChoices = (choices: Record<string, string>, values: Record<string, string> = {}): ConditionAnnex => ({
  ...FILLED_LEASE_CONDITION_ANNEX,
  choices: { ...FILLED_LEASE_CONDITION_ANNEX.choices, ...choices },
  values: { ...FILLED_LEASE_CONDITION_ANNEX.values, ...values },
});

describe('住宅租賃附件一對得回住宅租賃公告的原文', () => {
  it('12 項的內容與備註逐字相同；不同的地方都登記在差異清單，沒登記的差異讓測試失敗', () => {
    const rendered = rows(blankConditionAnnex());
    expect(rendered.map((r) => r.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const official of OFFICIAL_LEASE_CONDITION_ITEMS) {
      const row = rendered[official.no - 1];
      expect(canonical(row.content), `第 ${official.no} 項內容`).toBe(withDeviations(official.content, `附件一第 ${official.no} 項內容`, LEASE_CONDITION_ANNEX_DEVIATIONS));
      expect(canonical(row.remark), `第 ${official.no} 項備註`).toBe(withDeviations(official.remark, `附件一第 ${official.no} 項備註`, LEASE_CONDITION_ANNEX_DEVIATIONS));
    }
  });

  it('表頭與簽章欄照公告：出租人、承租人兩方；紙本印公告的空白日期，線上的寫法是登記的差異', () => {
    expect(canonical(conditionAnnexDateLine(blankConditionAnnex(), 'lease'))).toBe(canonical(OFFICIAL_LEASE_CONDITION_DATE_LINE));
    expect(LEASE_CONDITION_ANNEX_SIGNERS).toEqual(OFFICIAL_LEASE_CONDITION_SIGNERS);
    expect(canonical(conditionAnnexSigningDateLine('paper', 'lease'))).toBe(canonical(OFFICIAL_LEASE_CONDITION_SIGNING_DATE));
    const online = LEASE_CONDITION_ANNEX_DEVIATIONS.find((d) => d.where === '附件一簽署欄（線上簽署）')!;
    expect(canonical(online.official)).toBe(canonical(OFFICIAL_LEASE_CONDITION_SIGNING_DATE));
    expect(conditionAnnexSigningDateLine('online', 'lease')).toBe(online.ours);
  });

  it('差異清單的每一條都對得到官方原文（清單過期時失敗）', () => {
    for (const d of LEASE_CONDITION_ANNEX_DEVIATIONS) {
      const m = /第 (\d+) 項(內容|備註)$/.exec(d.where);
      if (!m) continue;
      const official = OFFICIAL_LEASE_CONDITION_ITEMS[Number(m[1]) - 1];
      expect(canonical(m[2] === '內容' ? official.content : official.remark), d.where).toContain(canonical(d.official));
    }
  });
});

describe('包租與住宅租賃兩份公告附件一的差異', () => {
  it('包租公告的原文套用差異清單之後，就是住宅租賃公告的原文；沒列出的差異讓測試失敗', () => {
    for (const master of OFFICIAL_CONDITION_ITEMS) {
      const lease = OFFICIAL_LEASE_CONDITION_ITEMS[master.no - 1];
      for (const part of ['content', 'remark'] as const) {
        const applied = LEASE_CONDITION_ANNEX_DIFFERENCES.filter((d) => d.no === master.no && d.part === part).reduce((text, d) => {
          expect(text, `第 ${master.no} 項${part}：差異「${d.masterLease}」`).toContain(canonical(d.masterLease));
          return text.replace(canonical(d.masterLease), canonical(d.lease));
        }, canonical(master[part]));
        expect(applied, `第 ${master.no} 項 ${part}`).toBe(canonical(lease[part]));
      }
    }
  });

  it('第 5、6、7、9 項多「由承租人修繕／改善」；第 9 項是四選一，不是包租的出租人或包租業維修', () => {
    const r = rows();
    expect(r[4].content).toContain('□由承租人修繕。');
    expect(r[5].content).toContain('□由承租人改善。');
    expect(r[6].content).toContain('□有□無超過容許值含量，若有超過之處理：');
    expect(r[8].content).toContain('□由出租人修繕後交屋。');
    expect(r[8].content).not.toContain('包租業');
  });
});

describe('第 4 項備註的義務人：住宅租賃照公告寫「住宅所有權人」，包租不改', () => {
  it('住宅租賃附件一第 4 項備註是公告原文，差異清單沒有這一筆；包租的附件一仍寫「住宅場所管理權人」', () => {
    expect(rows()[3].remark).toContain('住宅所有權人');
    expect(rows()[3].remark).not.toContain('管理權人');
    expect(LEASE_CONDITION_ANNEX_DEVIATIONS.some((d) => d.where === '附件一第 4 項備註')).toBe(false);
    expect(CONDITION_ANNEX_ITEMS[3].remark).toContain('住宅場所管理權人');
  });

  it('這一處和包租附件一不同，登記在平台文字的差異清單並寫了理由', () => {
    const [d] = LEASE_CONDITION_ANNEX_PLATFORM_DIFFERENCES.filter((x) => x.no === 4);
    expect(d.part).toBe('remark');
    expect(canonical(CONDITION_ANNEX_ITEMS[3].remark).replace(canonical(d.masterLease), canonical(d.lease))).toBe(canonical(rows()[3].remark));
    expect(d.why).toContain('消防法');
  });
});

describe('第 3 項車位', () => {
  it('選「無停車位」時印「無。」；還沒選時照公告印空白的車位欄', () => {
    expect(rows(withChoices({ parking: 'no' }))[2].content).toBe('無。');
    expect(rows()[2].content).toContain('汽車停車位種類及編號：');
  });

  it('有停車位時照公告印填好的內容', () => {
    const annex = withChoices({ parking: 'yes', carType: 'flat', carDeed: 'no', carPlan: 'no' }, { carLevel: '地下2', carNo: '15', carCount: '1' });
    expect(rows(annex)[2].content).toContain('地上（下）第地下2層■平面式停車位');
    expect(rows(annex)[2].content).toContain('編號：第15號停車位1個，□有■無獨立權狀。');
  });

  it('沒有車位不擋送簽；有車位時要選有無獨立權狀、有無檢附分管協議及圖說', () => {
    expect(codes(withChoices({ parking: 'no' }))).toEqual([]);
    expect(codes(FILLED_LEASE_CONDITION_ANNEX)).toEqual([]);
    expect(codes(withChoices({ parking: 'yes' }))).toEqual(['condition_annex.item3.car_deed', 'condition_annex.item3.car_plan']);
  });
});

describe('住宅租賃附件一的缺漏', () => {
  it('填完沒有問題；空白表單列出第 1、2、4 到 11 項', () => {
    expect(conditionAnnexIssues(FILLED_LEASE_CONDITION_ANNEX, 'lease')).toEqual([]);
    const issues = conditionAnnexIssues(blankConditionAnnex(), 'lease');
    for (const no of [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]) expect(issues.some((m) => m.startsWith(`現況確認書第 ${no} 項`)), `第 ${no} 項`).toBe(true);
    expect(issues.some((m) => m.startsWith('現況確認書第 3 項'))).toBe(false);
    expect(issues.some((m) => m.startsWith('現況確認書第 12 項'))).toBe(false);
  });

  it('第 5 項：選「由承租人修繕」算選好；選「其他」要寫內容', () => {
    expect(codes(withChoices({ leak: 'yes', leakHandling: 'tenant' }, { leakPlace: '浴室' }))).toEqual([]);
    expect(codes(withChoices({ leak: 'yes', leakHandling: 'other' }, { leakPlace: '浴室' }))).toEqual(['condition_annex.item5.leak_handling']);
  });

  it('第 7 項：做過檢測要填結果、選有無超過容許值；超過時要選處理方式', () => {
    expect(codes(withChoices({ chlorideTest: 'yes' }))).toEqual(['condition_annex.item7.chloride_result', 'condition_annex.item7.chloride_exceeded']);
    expect(codes(withChoices({ chlorideTest: 'yes', chlorideExceeded: 'yes' }, { chlorideResult: '0.2㎏/m3' }))).toEqual(['condition_annex.item7.chloride_handling']);
    expect(codes(withChoices({ chlorideTest: 'yes', chlorideExceeded: 'yes', chlorideHandling: 'tenant' }, { chlorideResult: '0.2㎏/m3' }))).toEqual([]);
  });

  it('第 7 項：處理方式選「其他」但沒填內容時列為缺漏；填了就沒有', () => {
    const base = { chlorideTest: 'yes', chlorideExceeded: 'yes', chlorideHandling: 'other' };
    expect(codes(withChoices(base, { chlorideResult: '0.2㎏/m3' }))).toEqual(['condition_annex.item7.chloride_handling']);
    expect(codes(withChoices(base, { chlorideResult: '0.2㎏/m3', chlorideHandlingOther: '由雙方另行協議' }))).toEqual([]);
  });

  it('第 9 項：處理方式選「其他」但沒填內容時列為缺漏；填了就沒有', () => {
    expect(codes(withChoices({ water: 'no', waterHandling: 'other' }))).toEqual(['condition_annex.item9.water_handling']);
    expect(codes(withChoices({ water: 'no', waterHandling: 'other' }, { waterHandlingOther: '房東另約時間處理' }))).toEqual([]);
  });

  it('第 9 項：不正常時要選處理方式；包租的 waterRepair 不算數', () => {
    const list = conditionAnnexIssueList(withChoices({ water: 'no', waterRepair: 'lessor' }), 'lease');
    expect(list).toEqual([{ code: 'condition_annex.item9.water_handling', item: 9, message: '現況確認書第 9 項請選供水及排水不正常的處理方式' }]);
    expect(codes(withChoices({ water: 'no', waterHandling: 'as_is' }))).toEqual([]);
  });

  it('選了這份公告沒有的選項（轉租的「承租人負責維修」）視為沒選', () => {
    expect(codes(withChoices({ water: 'no', waterHandling: 'lessee' }))).toEqual(['condition_annex.item9.water_handling']);
  });
});

describe('第 12 項由設備表產生（設備只填一次）', () => {
  it('名稱和公告相同的勾選並帶數量，其餘放進「其他」；已存的第 12 項內容不算數', () => {
    const stored = withChoices({ 'equipment:電視': 'on' }, { 'equipment:電視': '3' });
    const annex = leaseConditionAnnexOf(stored, [
      { name: '冷氣', quantity: 2 },
      { name: '除濕機', quantity: 1 },
    ]);
    const item12 = rows(annex)[11].content;
    expect(item12).toContain('■冷氣2臺');
    expect(item12).toContain('□電視＿＿＿臺');
    expect(item12).toContain('■其他除濕機×1。');
    // 其他項目照存的內容
    expect(annex.choices.unregistered).toBe('no');
  });

  it('設備表沒有任何一列時，第 12 項不勾任何項目', () => {
    const item12 = rows(leaseConditionAnnexOf(FILLED_LEASE_CONDITION_ANNEX, []))[11].content;
    expect(item12).not.toContain('■');
  });

  it('還沒存過時，其他項目空白', () => {
    expect(leaseConditionAnnexOf(undefined, [{ name: '冷氣', quantity: 1 }])).toEqual({
      version: 1,
      filledOn: '',
      choices: { 'equipment:冷氣': 'on' },
      values: { 'equipment:冷氣': '1' },
    });
  });
});
