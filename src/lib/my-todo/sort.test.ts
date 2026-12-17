import { describe, expect, it } from 'vitest';
import { remainingDays, sortMyTodo, type MyTodoInput } from './sort';

const TODAY = '2026-12-17';
const item = (id: string, over: Partial<MyTodoInput>): MyTodoInput => ({
  id,
  ruleKey: 'signing-pending',
  dueDate: null,
  waitingOnOthers: false,
  ...over,
});
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('remainingDays', () => {
  it('用日曆日相減，過月與閏年不出錯', () => {
    expect(remainingDays('2026-12-17', '2026-12-17')).toBe(0);
    expect(remainingDays('2026-12-17', '2027-01-02')).toBe(16);
    expect(remainingDays('2026-12-17', '2026-12-10')).toBe(-7);
    expect(remainingDays('2028-02-28', '2028-03-01')).toBe(2);
  });
  it('日期格式錯誤時丟錯', () => {
    expect(() => remainingDays('2026-12-17', '2026/12/20')).toThrow();
  });
});

describe('sortMyTodo：分組與順序', () => {
  it('固定順序：已逾期、期限將到、輪到我、等別人', () => {
    const r = sortMyTodo(
      [
        item('wait', { waitingOnOthers: true, dueDate: '2026-12-18' }),
        item('mine', { dueDate: '2027-03-01' }),
        item('soon', { dueDate: '2026-12-20' }),
        item('late', { dueDate: '2026-12-10' }),
      ],
      { today: TODAY },
    );
    expect(r.map((g) => g.group)).toEqual(['overdue', 'dueSoon', 'myTurn', 'waiting']);
    expect(r.map((g) => ids(g.items))).toEqual([['late'], ['soon'], ['mine'], ['wait']]);
  });

  it('空組也列出，順序不變', () => {
    expect(sortMyTodo([], { today: TODAY }).map((g) => g.group)).toEqual(['overdue', 'dueSoon', 'myTurn', 'waiting']);
  });

  it('同組依剩餘天數遞增；已逾期是逾期最久的在前', () => {
    const r = sortMyTodo(
      [
        item('a', { dueDate: '2026-12-09' }),
        item('b', { dueDate: '2026-12-01' }),
        item('c', { dueDate: '2026-12-16' }),
      ],
      { today: TODAY },
    );
    expect(ids(r[0].items)).toEqual(['b', 'a', 'c']);
    expect(r[0].items.map((i) => i.remainingDays)).toEqual([-16, -8, -1]);
  });

  it('期限當天是期限將到，不是已逾期', () => {
    const r = sortMyTodo([item('t', { dueDate: TODAY })], { today: TODAY });
    expect(ids(r[1].items)).toEqual(['t']);
    expect(r[0].items).toHaveLength(0);
  });

  it('期限將到的窗口：預設 7 日；規則可自訂（租約將到期 60 日）', () => {
    const r = sortMyTodo(
      [
        item('far', { dueDate: '2026-12-25' }), // 8 日後，預設窗口外
        item('edge', { dueDate: '2026-12-24' }), // 7 日後
        item('lease', { ruleKey: 'lease-expiring', dueDate: '2027-02-10' }), // 55 日後，窗口 60
      ],
      { today: TODAY },
    );
    expect(ids(r[1].items)).toEqual(['edge', 'lease']);
    expect(ids(r[2].items)).toEqual(['far']);
  });

  it('組織可覆寫個別規則的窗口，優先於規則表', () => {
    const r = sortMyTodo(
      [item('lease', { ruleKey: 'lease-expiring', dueDate: '2027-02-10' })], // 55 日後
      { today: TODAY, soonWindowOverrides: { 'lease-expiring': 30 } },
    );
    expect(r[1].items).toEqual([]);
    expect(ids(r[2].items)).toEqual(['lease']);
  });

  it('窗口設定不是非負整數時丟錯', () => {
    expect(() => sortMyTodo([], { today: TODAY, soonWindowOverrides: { 'lease-expiring': -1 } })).toThrow();
    expect(() => sortMyTodo([], { today: TODAY, defaultSoonWindowDays: 1.5 })).toThrow();
  });

  it('輪到我的組內：有期限的依剩餘天數，沒有期限的排最後，同值保持輸入順序', () => {
    const r = sortMyTodo(
      [
        item('nodate1', { ruleKey: 'signing-pending' }),
        item('far2', { dueDate: '2027-06-01' }),
        item('far1', { dueDate: '2027-05-01' }),
        item('nodate2', { ruleKey: 'signing-pending' }),
      ],
      { today: TODAY },
    );
    expect(ids(r[2].items)).toEqual(['far1', 'far2', 'nodate1', 'nodate2']);
  });
});

describe('sortMyTodo：沒有日數的法定義務', () => {
  it('只進「輪到我」，即使傳了過去的日期也不進已逾期、不進期限將到', () => {
    const r = sortMyTodo(
      [
        item('deposit', { ruleKey: 'deposit-return', dueDate: '2026-01-01' }),
        item('repair', { ruleKey: 'repair-demand', dueDate: TODAY }),
        item('renew', { ruleKey: 'non-renewal-notice', dueDate: '2026-12-18' }),
        item('hand', { ruleKey: 'handover-settlement', dueDate: '2026-11-01' }),
      ],
      { today: TODAY },
    );
    expect(r[0].items).toHaveLength(0);
    expect(r[1].items).toHaveLength(0);
    expect(ids(r[2].items)).toEqual(['deposit', 'repair', 'renew', 'hand']);
  });

  it('不當剩餘天數排序的截止日：remainingDays 是 null，排在有期限的項目之後', () => {
    const r = sortMyTodo(
      [
        item('deposit', { ruleKey: 'deposit-return', dueDate: '2020-01-01' }),
        item('dated', { dueDate: '2027-12-01' }),
      ],
      { today: TODAY },
    );
    expect(ids(r[2].items)).toEqual(['dated', 'deposit']);
    expect(r[2].items[1].remainingDays).toBeNull();
  });

  it('等別人時也不排進逾期；留在「等別人」', () => {
    const r = sortMyTodo(
      [item('d', { ruleKey: 'deposit-return', dueDate: '2020-01-01', waitingOnOthers: true })],
      { today: TODAY },
    );
    expect(ids(r[3].items)).toEqual(['d']);
    expect(r[3].items[0].remainingDays).toBeNull();
  });
});

describe('sortMyTodo：等別人獨立一組', () => {
  it('等別人的項目即使逾期也只留在「等別人」，組內依剩餘天數', () => {
    const r = sortMyTodo(
      [
        item('w2', { waitingOnOthers: true, dueDate: '2026-12-30' }),
        item('w1', { waitingOnOthers: true, dueDate: '2026-12-01' }),
      ],
      { today: TODAY },
    );
    expect(r[0].items).toHaveLength(0);
    expect(ids(r[3].items)).toEqual(['w1', 'w2']);
  });
});

describe('sortMyTodo：標示', () => {
  it('每個項目帶來源標籤：有依據的是依法規，預設值是組織預設，不寫「法定」', () => {
    const r = sortMyTodo(
      [
        item('s', { ruleKey: 'review-period', dueDate: '2026-12-20' }),
        item('d', { ruleKey: 'rent-grace', dueDate: '2026-12-20' }),
      ],
      { today: TODAY },
    );
    const [s, d] = r[1].items;
    expect(s.origin).toBe('statutory');
    expect(s.legalBasis.length).toBeGreaterThan(0);
    expect(d.origin).toBe('org-default');
    expect(d.legalBasis).toEqual([]);
    expect(d.originLabel).not.toContain('法定');
    expect(d.label).not.toContain('法定');
  });

  it('未知的規則鍵丟錯', () => {
    expect(() => sortMyTodo([item('x', { ruleKey: 'nope' as never })], { today: TODAY })).toThrow();
  });

  it('不改動輸入陣列', () => {
    const input = [item('b', { dueDate: '2026-12-20' }), item('a', { dueDate: '2026-12-18' })];
    const copy = structuredClone(input);
    sortMyTodo(input, { today: TODAY });
    expect(input).toEqual(copy);
  });
});
