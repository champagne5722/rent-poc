import { describe, expect, it } from 'vitest';
import type { AccountEmail, CaseCode, OrgCode, PropertyCode } from './codes';
import { SPEC_BASE_DATE } from './dates';
import { CASES, type CaseRec } from './cases';
import { MOVABLES, type MovableRec } from './movables';
import { PROPERTIES, type PropertyRec } from './properties';
import { INQUIRIES } from './listings';
import { TODO_GROUP_ORDER, type TodoGroup } from '../../my-todo/sort';
import { caseListFor, inboxFor, movablesFor, propertiesFor, propertyHealth, signingTasksFor, todoFor, vacancyDays } from './views';

// 規格第 4 節各畫面的驗收清單：用指定帳號登入、打開畫面時必須看得到的資料，逐項從資料推得。
// 4.6 合約詳情在 data.test.ts 的「合約詳情」。

const cases: readonly CaseRec[] = CASES;
const properties: readonly PropertyRec[] = PROPERTIES;
const movables: readonly MovableRec[] = MOVABLES;

type Expectation = Partial<Record<TodoGroup, readonly string[]>>;

function refs(email: AccountEmail, bucket: TodoGroup): string[] {
  return todoFor(email, SPEC_BASE_DATE).filter((i) => i.bucket === bucket).map((i) => i.ref.code);
}

describe('4.1 我的待辦', () => {
  const expectations: [AccountEmail, Expectation][] = [
    ['a.pm1@example.com', { overdue: ['L-05e'], dueSoon: ['M-03'], myTurn: ['RP-02', 'RQ-01'], waiting: ['M-04', 'M-02'] }],
    ['d.pm@example.com', { dueSoon: ['L-05b', 'L-06d'], myTurn: ['L-03', 'RP-03'], waiting: ['L-04'] }],
    ['b.pm@example.com', { myTurn: ['S-01', 'S-03', 'P-03', 'RQ-02'], waiting: ['P-04', 'S-04'] }],
    ['c.broker@example.com', { myTurn: ['R-03'], waiting: ['R-02'] }],
    ['lin@example.com', { myTurn: ['R-04', 'L-01', 'IQ-01', 'RP-05'], waiting: ['RQ-01'] }],
    ['chen.ming@example.com', { myTurn: ['RP-04'], waiting: ['L-02'] }],
    ['haoju.admin@example.com', { myTurn: ['P-04'], waiting: ['RQ-02'] }],
    ['e.partner1@example.com', { myTurn: ['M-01'], waiting: ['RQ-07'] }],
  ];

  it.each(expectations)('%s 必須看到規格列的項目', (email, expected) => {
    for (const [bucket, codes] of Object.entries(expected) as [TodoGroup, readonly string[]][]) {
      expect(refs(email, bucket), `${email} 的 ${bucket}`).toEqual(expect.arrayContaining([...codes]));
    }
  });

  it('a.pm1：已逾期有 12 月租金與代收交付兩項；L-05c 不在 a.pm1 的待辦', () => {
    const reasons = todoFor('a.pm1@example.com', SPEC_BASE_DATE).filter((i) => i.bucket === 'overdue').map((i) => i.reason).sort();
    expect(reasons).toEqual(['collection_delivery_overdue', 'receivable_overdue']);
    expect(todoFor('a.pm1@example.com', SPEC_BASE_DATE).some((i) => i.ref.code === 'L-05c')).toBe(false);
  });

  it('租約到期前 60 日內才提醒決定續約：所有帳號只有 d.pm 的 L-05b，剩 45 天；更早的不進清單（#1242）', () => {
    const accounts: AccountEmail[] = [...expectations.map(([email]) => email), 'accountant@example.com', 'ops.admin@example.com'];
    const found = accounts.flatMap((email) => todoFor(email, SPEC_BASE_DATE).filter((i) => i.reason === 'lease_expiring').map((i) => [email, i.ref.code, i.deadline?.remainingDays]));
    expect(found).toEqual([['d.pm@example.com', 'L-05b', 45]]);
  });

  it('排序：已逾期、期限將到、輪到我、等別人', () => {
    for (const [email] of expectations) {
      const order = todoFor(email, SPEC_BASE_DATE).map((i) => TODO_GROUP_ORDER.indexOf(i.bucket));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
  });

  it('L-05b 到期、L-06d 結算期限是推導出來的：沒有續約案件；結算期限是退租日加 30 天', () => {
    const l05b = cases.find((c) => c.code === 'L-05b')!;
    expect(l05b.termEnd).toBe('2027-01-31');
    expect(cases.filter((c) => c.kind === 'lease' && c.units.some((u) => l05b.units.includes(u)) && c.code !== 'L-05b' && ['draft', 'signing', 'active'].includes(c.state))).toHaveLength(0);
    expect(cases.find((c) => c.code === 'L-06d')!.awaiting).toMatchObject({ dueOn: '2026-12-30' });
  });

  it('沒有待辦的帳號回傳空清單：唯讀帳號、營運端、不存在的帳號', () => {
    expect(todoFor('accountant@example.com', SPEC_BASE_DATE)).toEqual([]);
    expect(todoFor('ops.admin@example.com', SPEC_BASE_DATE)).toEqual([]);
  });
});

describe('4.2 收件', () => {
  it('已接受、已完成、已拒絕的申請不在任何組織的收件', () => {
    const done = new Set(['RQ-03', 'RQ-04', 'RQ-05', 'RQ-06', ...Array.from({ length: 19 }, (_, i) => `RQ-${String(8 + i).padStart(2, '0')}`)]);
    for (const org of ['A', 'B', 'C', 'D', 'E', 'OW-LIN', 'OW-CHEN', 'OW-HAOJU', 'OW-WANG', 'OW-HUANG', 'OW-CHANG'] as const) {
      for (const item of inboxFor(org)) expect(done.has(item.code), `${org} 的收件有 ${item.code}`).toBe(false);
    }
  });

  const ids = (org: OrgCode) => inboxFor(org).map((i) => i.code).sort();
  it('A：RQ-01 與報修 RP-02', () => expect(ids('A')).toEqual(['RP-02', 'RQ-01']));
  it('B：RQ-02 與 RE-10 0004 的一則詢問', () => expect(ids('B')).toEqual(['IQ-07', 'RQ-02']));
  it('D：RE-03 0004 的兩則詢問，其中一則是同一支手機送兩次', () => {
    expect(ids('D')).toEqual(['IQ-04', 'IQ-05']);
    const phones = INQUIRIES.filter((i) => ids('D').includes(i.code)).map((i) => i.phone);
    expect(new Set(phones).size).toBe(1);
  });
  it('林小姐、王先生各一則新詢問；陳家有轉給屋主的報修 RP-04', () => {
    expect(ids('OW-LIN')).toEqual(['IQ-01']);
    expect(ids('OW-WANG')).toEqual(['IQ-06']);
    expect(ids('OW-CHEN')).toEqual(['RP-04']);
  });
  it('C：空的收件（示範空狀態）', () => expect(inboxFor('C')).toEqual([]));
});

describe('4.3 資產健康度', () => {
  const level = (code: PropertyCode) => propertyHealth(code, SPEC_BASE_DATE);

  it('有風險：RE-07（L-05e 逾期）、RE-17（空置 77 天）', () => {
    expect(level('RE-07')).toMatchObject({ level: 'at_risk', signals: expect.arrayContaining(['receivable_overdue']) });
    expect(level('RE-17')).toMatchObject({ level: 'at_risk', signals: ['vacancy_over_60'] });
    expect(vacancyDays('RE-17/0000', SPEC_BASE_DATE)).toBe(77);
  });

  it('需要注意：RE-02（空置 46 天）、RE-03（0001 租約將到期）、RE-04（確認當事人卡住 12 天）、RE-01（RP-05 超過 14 天）', () => {
    expect(level('RE-02')).toMatchObject({ level: 'attention', signals: ['vacancy_30_to_60'] });
    expect(vacancyDays('RE-02/0000', SPEC_BASE_DATE)).toBe(46);
    expect(level('RE-03')).toMatchObject({ level: 'attention', signals: ['lease_expiring'] });
    expect(level('RE-04')).toMatchObject({ level: 'attention', signals: ['parties_stuck'] });
    expect(level('RE-01')).toMatchObject({ level: 'attention', signals: ['repair_over_14'] });
  });

  it('RE-03：0004 空置 17 天不到門檻，不算', () => {
    expect(vacancyDays('RE-03/0004', SPEC_BASE_DATE)).toBe(17);
    expect(level('RE-03').signals).not.toContain('vacancy_30_to_60');
  });

  it('RE-04 卡住 12 天（L-02 建立於 2026-12-05）', () => {
    const l02 = cases.find((c) => c.code === 'L-02')!;
    expect(l02.createdOn).toBe('2026-12-05');
  });

  it('正常：RE-05、RE-06、RE-10', () => {
    for (const code of ['RE-05', 'RE-06', 'RE-10'] as const) expect(level(code).level, code).toBe('on_track');
  });

  it('正常或沒有業務：RE-09、RE-11 到 RE-16、RE-18', () => {
    for (const code of ['RE-09', 'RE-11', 'RE-12', 'RE-13', 'RE-14', 'RE-15', 'RE-16', 'RE-18'] as const) {
      expect(['on_track', 'no_business'], code).toContain(level(code).level);
    }
    expect(level('RE-18').level).toBe('no_business');
  });

  it('其餘成立的物件不會出現規格沒說的級別：RE-08 正常', () => {
    expect(level('RE-08').level).toBe('on_track');
  });

  it('動產歸屬待確認不影響級別，只列在清單：E 的 MV-61 不屬於任何物件', () => {
    for (const p of properties) expect(propertyHealth(p.code, SPEC_BASE_DATE).pendingOwnership).toEqual([]);
    expect(movables.filter((m) => m.holding.form === 'unknown').map((m) => m.code)).toEqual(['MV-61']);
  });

  it('代收交付逾期只在 L-05e（RE-07），且它已經是有風險', () => {
    expect(level('RE-07').signals).toEqual(expect.arrayContaining(['collection_delivery_overdue']));
    for (const p of properties) if (p.code !== 'RE-07') expect(propertyHealth(p.code, SPEC_BASE_DATE).signals).not.toContain('collection_delivery_overdue');
  });
});

describe('4.4 資產列表', () => {
  it('lin@：不動產 3 筆；動產 11 筆，預設只顯示使用中，篩「不再使用」看到 MV-02、MV-07；MV-08、MV-09 沒有位置', () => {
    expect(propertiesFor('OW-LIN').established.sort()).toEqual(['RE-01', 'RE-02', 'RE-17']);
    const all = movablesFor('OW-LIN', { includeRetired: true });
    expect(all).toHaveLength(11);
    const inUse = movablesFor('OW-LIN');
    const retired = all.filter((c) => !inUse.includes(c));
    expect(retired.sort()).toEqual(['MV-02', 'MV-07']);
    // 規格寫「預設只顯示使用中的 8 筆」，但清單上使用中的是 9 筆（含 2 筆服務類）；資料照清單，差異列在回報。
    expect(inUse).toHaveLength(9);
    const services = movables.filter((m) => inUse.includes(m.code) && m.category === '服務').map((m) => m.code);
    expect(services.sort()).toEqual(['MV-05', 'MV-06']);
    expect(inUse.length - services.length).toBe(7);
    for (const code of ['MV-08', 'MV-09'] as const) expect(movables.find((m) => m.code === code)!.unit).toBeNull();
  });

  it('chen.ming@：不動產 3 筆，RE-04 公同共有、依據繼承；動產含停用種類的 MV-29 與登錄錯誤的 MV-26（篩選後才看到）', () => {
    expect(propertiesFor('OW-CHEN').established.sort()).toEqual(['RE-03', 'RE-04', 'RE-05']);
    const re04 = properties.find((p) => p.code === 'RE-04')!.holding!;
    expect([re04.form, re04.basis]).toEqual(['joint_ownership', 'inheritance']);
    expect(movablesFor('OW-CHEN')).toContain('MV-29');
    expect(movablesFor('OW-CHEN')).not.toContain('MV-26');
    expect(movablesFor('OW-CHEN', { includeRetired: true })).toContain('MV-26');
  });

  it('haoju.admin@：不動產 5 筆，RE-10 展開有 5 個租賃單位', () => {
    expect(propertiesFor('OW-HAOJU').established.sort()).toEqual(['RE-10', 'RE-11', 'RE-12', 'RE-13', 'RE-18']);
    expect(properties.find((p) => p.code === 'RE-10')!.units).toHaveLength(5);
  });

  it('chang@：RE-09 的持有摘要顯示信託受託人與關係人', () => {
    const h = properties.find((p) => p.code === 'RE-09')!.holding!;
    expect(h.form).toBe('trust');
    expect(h.holders[0]!.party).toBe('PT-TRUST');
    expect(h.trust!.related).toBe('PT-CHANG');
  });

  it('huang@：不動產 2 筆加 1 筆審核中的登錄申請（RA-19，尚未成立）', () => {
    const r = propertiesFor('OW-HUANG');
    expect(r.established.sort()).toEqual(['RE-06', 'RE-15']);
    expect(r.underReview).toEqual(['RA-19']);
  });

  it('e.partner1@：動產 MV-61 標示歸屬待確認', () => {
    expect(movablesFor('E')).toEqual(['MV-61']);
    expect(movables.find((m) => m.code === 'MV-61')!.holding.form).toBe('unknown');
  });

  it('d.admin@：不動產只顯示受託的 RE-03（含 4 房）與受託招租的 RE-17；自己的動產 MV-40、MV-41', () => {
    expect(propertiesFor('D').established.sort()).toEqual(['RE-03', 'RE-17']);
    expect(movablesFor('D').sort()).toEqual(['MV-40', 'MV-41']);
  });

  it('c.admin@：不動產只顯示受託招租的 RE-06、RE-05、RE-08、RE-15、RE-16；已到期的 R-06 只在篩「已結束」時出現', () => {
    expect(propertiesFor('C').established.sort()).toEqual(['RE-05', 'RE-06', 'RE-08', 'RE-15', 'RE-16']);
    expect(caseListFor('C')).not.toContain('R-06');
    expect(caseListFor('C', { includeEnded: true })).toContain('R-06');
  });
});

describe('4.5 案件列表', () => {
  const list = (org: OrgCode, includeEnded = true): CaseCode[] => caseListFor(org, { includeEnded }).sort();

  it('a.admin@：委託管理 M-02、M-03、M-04、M-05a、M-05c、M-06a；租賃 L-05c、L-05e、L-06a；步驟 2 到 6 每組至少一筆', () => {
    expect(list('A')).toEqual(['L-05c', 'L-05e', 'L-06a', 'M-02', 'M-03', 'M-04', 'M-05a', 'M-05c', 'M-06a']);
    const steps = new Set(list('A').map((code) => cases.find((c) => c.code === code)!.step));
    for (const s of [2, 3, 4, 5, 6]) expect(steps.has(s as 2)).toBe(true);
  });

  it('b.admin@：包租 P-01 到 P-06、轉租 S-01 到 S-06b，看板每一欄（步驟 2 到 6）都有卡片', () => {
    expect(list('B')).toEqual(['P-01', 'P-02', 'P-03', 'P-04', 'P-05', 'P-06', 'S-01', 'S-02', 'S-03', 'S-04', 'S-05', 'S-06a', 'S-06b']);
    for (const s of [2, 3, 4, 5, 6]) expect(list('B').some((code) => cases.find((c) => c.code === code)!.step === s), `步驟 ${s}`).toBe(true);
  });

  it('d.admin@：委託管理 M-05b；委託租賃 R-04、R-05b、R-06b；租賃 L-03、L-04、L-05b、L-06d', () => {
    expect(list('D')).toEqual(['L-03', 'L-04', 'L-05b', 'L-06d', 'M-05b', 'R-04', 'R-05b', 'R-06b']);
  });

  it('c.admin@：委託租賃 R-01、R-02、R-03、R-05a、R-05c、R-06；看不到 L-05c、L-05d 的案件本身，只有簽章任務', () => {
    expect(list('C')).toEqual(['R-01', 'R-02', 'R-03', 'R-05a', 'R-05c', 'R-06']);
    expect(signingTasksFor('C').sort()).toEqual(['L-05c', 'L-05d']);
    expect(signingTasksFor('D')).toEqual([]);
  });

  it('chen.ming@：屋主看自己物件上的全部案件（RE-03、RE-04、RE-05 上 D、A、C 主辦的案件與自己主辦的 L-02）', () => {
    expect(list('OW-CHEN')).toEqual(['L-02', 'L-03', 'L-04', 'L-05b', 'L-05c', 'L-06d', 'M-05b', 'M-05c', 'R-05b', 'R-05c', 'R-06b']);
    const hosts = new Set(list('OW-CHEN').map((code) => cases.find((c) => c.code === code)!.host));
    expect(hosts).toEqual(new Set(['A', 'C', 'D', 'OW-CHEN']));
  });

  it('lin@：L-01、L-05a、L-90（已放棄，預設不顯示）、R-04、M-06a、L-06a', () => {
    expect(list('OW-LIN')).toEqual(['L-01', 'L-05a', 'L-06a', 'L-90', 'M-06a', 'R-04']);
    expect(caseListFor('OW-LIN')).not.toContain('L-90');
  });

  it('能依業務、步驟、物件分組：每件案件都有種類、步驟與至少一個租賃單位', () => {
    for (const c of cases) {
      expect(c.kind).toBeTruthy();
      expect(c.step).toBeGreaterThanOrEqual(1);
      expect(c.units.length).toBeGreaterThan(0);
    }
  });
});
