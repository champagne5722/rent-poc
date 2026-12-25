import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, DEFAULT_TEMPLATE, OPTIONAL_CLAUSES, bindTemplate, defaultLibraryOf, findClause, upgradedTemplateBinding } from '../clause-library';
import { canonical } from '../official-forms/verbatim-kit';
import { LEASE_NOTICE_OPTIONAL_CLAUSE_DEVIATIONS } from './deviations';
import { OFFICIAL_PROHIBITED_POINTS, OFFICIAL_RECORDED_POINTS } from './official.fixture';

// 選用條款「提前解約違約金」與「禁止轉租」逐字對照公告第八、十四、十七、十八點與不得記載事項（#1335）。
// 和公告衝突或已被新條文涵蓋的，不再提供給 v7 的草稿。已建立的 v6 以下合約，快照原樣保留（ADR-0005）。

const official = (point: number) => canonical(OFFICIAL_RECORDED_POINTS[point - 1].body);
const earlyExit = findClause('early-exit', OPTIONAL_CLAUSES)!;
const sublet = findClause('sublet', OPTIONAL_CLAUSES)!;

describe('兩條選用條款和公告的對照', () => {
  it('提前解約違約金：寫死「任一方」得終止並付「相當於一個月租金」，和第十四點「□得□不得任意終止」「最高不得超過一個月租金額」衝突', () => {
    expect(earlyExit.body).toContain('任一方欲終止契約者');
    expect(earlyExit.body).toContain('給付相當於一個月租金之違約金');
    expect(official(14)).toContain(canonical('租賃雙方□得□不得任意終止租約'));
    expect(official(14)).toContain(canonical('最高不得超過一個月租金額之違約金'));
    // 公告的違約金是上限，條款是固定金額，也沒有讓雙方選「不得」
    expect(canonical(earlyExit.body)).not.toContain(canonical('最高不得超過'));
  });

  it('禁止轉租：第八點第三項已規定經出租人同意始得轉租；條款的「逕行終止」和第十七點第二項要三十日前書面通知衝突', () => {
    expect(sublet.body).toContain('違反者出租人得逕行終止本契約');
    expect(official(8)).toContain(canonical('承租人應經出租人同意始得將本租賃住宅之全部或一部分轉租'));
    expect(official(17)).toContain(canonical('（六）承租人違反第八點第三項規定，擅自將租賃住宅轉租或轉讓租賃權予他人。'));
    expect(official(17)).toContain(canonical('依前項第二款至第四款、第六款至第九款規定終止者，於終止前三十日'));
  });

  it('水電費分擔：費用負擔是第六點的內容，v7 照公告印空白勾選框，這條會把費用印成已經約定', () => {
    const utilities = findClause('utilities', OPTIONAL_CLAUSES)!;
    expect(utilities.body).toContain('由承租人依實際用量或帳單金額負擔');
    expect(official(6)).toContain(canonical('□由出租人負擔。□由承租人負擔。'));
  });

  it('兩條都沒有不得記載事項的文字，但仍然不再提供', () => {
    expect(OFFICIAL_PROHIBITED_POINTS).toHaveLength(10);
    for (const clause of [earlyExit, sublet]) expect(clause.body).not.toMatch(/拋棄審閱|僅供參考|不得申報|不得遷入戶籍|繳回|僅以電話|租金補貼/);
  });
});

describe('v7 的選用條款庫', () => {
  it('不提供提前解約違約金、禁止轉租與水電費分擔；v6 照舊四條', () => {
    expect(defaultLibraryOf(DEFAULT_TEMPLATE)).toBe(OPTIONAL_CLAUSES);
    const ids = defaultLibraryOf(LEASE_TEMPLATE_V7).map((c) => c.id);
    expect(ids).not.toContain('early-exit');
    expect(ids).not.toContain('sublet');
    expect(ids).not.toContain('utilities');
    expect(ids).toContain('pet');
  });

  it('v7 的新草稿勾了也不快照；v6 照舊', () => {
    expect(LEASE_TEMPLATE_V7.version).toBe(7);
    expect(bindTemplate(['sublet', 'early-exit', 'utilities', 'pet'], { template: LEASE_TEMPLATE_V7 }).clauses.map((c) => c.id)).toEqual(['pet']);
    expect(bindTemplate(['sublet', 'early-exit', 'pet'], { template: DEFAULT_TEMPLATE }).clauses.map((c) => c.id)).toEqual(['pet', 'sublet', 'early-exit']);
  });

  it('v6 的草稿明確升到 v7 時拿掉這幾條，其他照舊重取最新條文', () => {
    const v6 = bindTemplate(['sublet', 'early-exit', 'pet'], { template: DEFAULT_TEMPLATE });
    const upgraded = upgradedTemplateBinding(v6, { template: LEASE_TEMPLATE_V7 });
    expect(upgraded.templateVersion).toBe(7);
    expect(upgraded.clauses.map((c) => c.id)).toEqual(['pet']);
  });
});

describe('寵物飼養（條款版本 3，#1492）', () => {
  const pet = findClause('pet')!;
  const body = canonical(pet.body);

  it('責任照公告第十二點第二、三項：善良管理人的注意、違反而毀損滅失才賠償、依約定或性質使用的變更毀損除外', () => {
    expect(pet.version).toBe(3);
    for (const text of ['應以善良管理人之注意，保管、使用租賃住宅', '應負損害賠償責任。但依約定之方法或依租賃住宅之性質使用、收益，致有變更或毀損者，不在此限。']) {
      expect(official(12)).toContain(canonical(text));
      expect(body).toContain(canonical(text));
    }
    expect(body).toContain(canonical('違反此項義務，致租賃住宅毀損或滅失者'));
  });

  it('沒有公告以外的責任，也不用「本房屋」', () => {
    expect(pet.body).not.toMatch(/鄰居|異味|回復原狀|本房屋/);
  });

  it('保留的選用條款和公告不同的地方都登記在差異清單', () => {
    expect(LEASE_NOTICE_OPTIONAL_CLAUSE_DEVIATIONS.map((d) => d.clauseId)).toEqual(defaultLibraryOf(LEASE_TEMPLATE_V7).map((c) => c.id));
    for (const d of LEASE_NOTICE_OPTIONAL_CLAUSE_DEVIATIONS) {
      expect(official(12)).toContain(canonical(d.official));
      expect(canonical(findClause(d.clauseId)!.body)).toBe(canonical(d.ours));
      expect(d.reason.length).toBeGreaterThan(10);
    }
  });
});
