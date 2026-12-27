import { describe, expect, it } from 'vitest';
import { decideNotice, earliestTerminationDate, type NoticeFacts, type NoticeInput } from './rules';

// 終止通知的日期規則與檢查（#1603，規格 #1585「終止通知」）。純函式，沒有資料庫。

describe('最早的終止日：依據表的每一列（#1585）', () => {
  it.each([
    ['約定得任意終止，承租人：送達後滿一個月', 'agreed_any_time', 'lessee', '2026-01-10', '2026-02-10'],
    ['約定得任意終止，出租人：滿一個月再算到當月月底', 'agreed_any_time', 'lessor', '2026-01-10', '2026-02-28'],
    ['出租人的法定事由：滿 30 日', 'lessor_statutory', 'lessor', '2026-01-10', '2026-02-09'],
    ['收回重建：滿三個月', 'lessor_rebuild', 'lessor', '2026-01-10', '2026-04-10'],
    ['承租人的法定事由：滿 30 日', 'lessee_statutory', 'lessee', '2026-01-10', '2026-02-09'],
    ['承租人死亡，繼承人終止：滿 30 日', 'lessee_death', 'lessee_heir', '2026-01-10', '2026-02-09'],
  ] as const)('%s', (_label, basis, givenBy, servedOn, expected) => {
    expect(earliestTerminationDate(basis, givenBy, servedOn)).toBe(expected);
  });

  // 民法第 120、121 條：始日不算入；最後之月沒有相當日時，以那個月的末日為期間末日
  it.each([
    ['跨年', 'lessee', '2026-12-28', '2027-01-28'],
    ['跨年，出租人算到月底', 'lessor', '2026-12-28', '2027-01-31'],
    ['起算日 1 月 31 日，2 月沒有相當日', 'lessee', '2026-01-30', '2026-02-28'],
    ['起算日 2 月 1 日', 'lessee', '2026-01-31', '2026-02-28'],
    ['閏年', 'lessee', '2028-01-30', '2028-02-29'],
    ['2 月底送達，起算日是 3 月 1 日', 'lessee', '2026-02-28', '2026-03-31'],
    ['剛好月底，出租人不再往後推', 'lessor', '2026-02-28', '2026-03-31'],
  ] as const)('一個月的邊界：%s', (_label, givenBy, servedOn, expected) => {
    expect(earliestTerminationDate('agreed_any_time', givenBy, servedOn)).toBe(expected);
  });
});

const FACTS: NoticeFacts = { caseKind: 'lease', agreedAnyTime: true, emailAgreed: false, termEnd: '2027-12-31', today: '2026-03-01' };
const INPUT: NoticeInput = {
  givenBy: 'lessee',
  basis: 'agreed_any_time',
  cause: null,
  noticedOn: '2026-01-08',
  servedOn: '2026-01-10',
  method: 'mail',
  terminationDate: '2026-02-10',
  demandNoticedOn: null,
  demandDeadlineOn: null,
  reason: '承租人工作調動',
};
const refuse = (input: Partial<NoticeInput>, facts: Partial<NoticeFacts> = {}) => {
  const result = decideNotice({ ...INPUT, ...input }, { ...FACTS, ...facts });
  return result.ok ? 'ok' : result.reason;
};

describe('一筆通知能不能記', () => {
  it('終止日剛好是最早的一天：可以，並帶出最早的一天', () => {
    expect(decideNotice(INPUT, FACTS)).toEqual({ ok: true, earliestDate: '2026-02-10' });
  });

  it('終止日早一天：擋下，帶出最早的一天', () => {
    expect(decideNotice({ ...INPUT, terminationDate: '2026-02-09' }, FACTS)).toEqual({ ok: false, reason: 'before_earliest', earliestDate: '2026-02-10' });
  });

  it('契約勾「不得任意終止」：第一種依據不能用，法定事由仍能用', () => {
    expect(refuse({}, { agreedAnyTime: false })).toBe('any_time_not_agreed');
    expect(refuse({ basis: 'lessee_statutory', cause: 'long_term_care' }, { agreedAnyTime: false })).toBe('ok');
    expect(refuse({ basis: 'lessor_rebuild', givenBy: 'lessor', terminationDate: '2026-04-10' }, { agreedAnyTime: false })).toBe('ok');
  });

  it('出租人依任意終止：終止日必須是月底', () => {
    expect(refuse({ givenBy: 'lessor', terminationDate: '2026-03-15' })).toBe('not_month_end');
    expect(refuse({ givenBy: 'lessor', terminationDate: '2026-03-31' })).toBe('ok');
  });

  it('依據與通知的一方必須對得上', () => {
    expect(refuse({ basis: 'lessor_statutory', cause: 'rent_arrears', givenBy: 'lessee' })).toBe('wrong_party');
    expect(refuse({ givenBy: 'lessee_heir' })).toBe('wrong_party');
  });

  it('法定事由必須寫明是哪一種，而且屬於那一方', () => {
    expect(refuse({ basis: 'lessee_statutory' })).toBe('cause_required');
    expect(refuse({ basis: 'lessee_statutory', cause: 'rent_arrears' })).toBe('cause_mismatch');
    expect(refuse({ cause: 'other' })).toBe('cause_mismatch');
  });

  // 期限不必早於通知日：催告與終止得寫在同一封信（屆期不付就終止），系統不判斷催告有沒有效
  it('欠租：催告日與期限都要有；期限不得早於催告日，催告日不得晚於通知日', () => {
    const arrears = { basis: 'lessor_statutory', givenBy: 'lessor', cause: 'rent_arrears' } as const;
    expect(refuse(arrears)).toBe('demand_required');
    expect(refuse({ ...arrears, demandNoticedOn: '2025-12-20' })).toBe('demand_required');
    expect(refuse({ ...arrears, demandNoticedOn: '2026-01-09', demandDeadlineOn: '2026-01-20' })).toBe('demand_dates_reversed');
    expect(refuse({ ...arrears, demandNoticedOn: '2026-01-05', demandDeadlineOn: '2026-01-04' })).toBe('demand_dates_reversed');
    expect(refuse({ ...arrears, demandNoticedOn: '2025-12-20', demandDeadlineOn: '2026-01-05' })).toBe('ok');
    expect(refuse({ ...arrears, demandNoticedOn: '2026-01-08', demandDeadlineOn: '2026-01-20' })).toBe('ok');
    expect(refuse({ demandNoticedOn: '2025-12-20', demandDeadlineOn: '2026-01-05' })).toBe('demand_not_applicable');
  });

  it('Email 只有契約約定得用電子郵件通知時能記；郵寄與對方簽收的當面交付都能記', () => {
    expect(refuse({ method: 'email' })).toBe('email_not_agreed');
    expect(refuse({ method: 'email' }, { emailAgreed: true })).toBe('ok');
    expect(refuse({ method: 'hand_delivery_signed' })).toBe('ok');
  });

  it('日期：送達日不得晚於今天，也不得早於通知日；終止日不得晚於租期迄日', () => {
    expect(refuse({ servedOn: '2026-03-02', terminationDate: '2026-04-30' })).toBe('served_in_future');
    expect(refuse({ noticedOn: '2026-01-11' })).toBe('served_before_noticed');
    expect(refuse({ terminationDate: '2028-01-01' })).toBe('after_term_end');
    expect(refuse({}, { termEnd: '2026-01-31' })).toBe('term_ends_first');
    expect(refuse({ terminationDate: '2028-01-01' }, { termEnd: null })).toBe('ok');
  });

  it('包租案件的承租人是業者，沒有繼承人終止，也沒有長期療養', () => {
    expect(refuse({ basis: 'lessee_death', givenBy: 'lessee_heir' }, { caseKind: 'master_lease' })).toBe('basis_not_applicable');
    expect(refuse({ basis: 'lessee_statutory', cause: 'long_term_care' }, { caseKind: 'master_lease' })).toBe('cause_mismatch');
  });
});
