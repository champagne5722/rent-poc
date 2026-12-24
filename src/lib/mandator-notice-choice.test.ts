import { describe, expect, it } from 'vitest';
import {
  MANDATOR_NOTICE_TEXT_VERSION,
  mandatorNoticeState,
  parseMandatorNoticeInput,
  recordedMandatorChoice,
  withoutUnrecordedMandatorTicks,
} from './mandator-notice-choice';
import type { ManagementContractFields } from './types';

// 委託管理的電子通知同意由委託人本人選（#1321）。業者代勾的（沒有選擇紀錄）不算數。

const base = (mandator: unknown, email = 'owner@example.com'): ManagementContractFields =>
  ({
    mandatorName: '陳屋主',
    mandatorEmail: email,
    mandataryName: '王建國',
    mandataryEmail: 'wang@example.com',
    termStart: '',
    termEnd: '',
    feeMode: null,
    feeValue: null,
    extra: '',
    templateId: 'management-agreement',
    templateVersion: 6,
    clauses: [],
    managementTerms: { electronicNotice: { mandator: mandator as never, mandatary: { email: true, platform: false } } },
  }) as ManagementContractFields;

const RECORDED = { email: true, platform: false, textVersion: 1, partyId: '01JTESTPARTY0000000000000A', chosenAt: '2026-12-24T01:00:00+00:00' };

describe('委託人的電子通知選擇', () => {
  it('有選擇紀錄（誰、何時、文字版本）才算委託人選過', () => {
    expect(recordedMandatorChoice(base(RECORDED))).toEqual(RECORDED);
    expect(mandatorNoticeState(base(RECORDED))).toBe('chosen');
  });

  it('業者代勾的舊資料沒有選擇紀錄，視為還沒選，不當作同意也不當作不同意', () => {
    expect(recordedMandatorChoice(base({ email: true, platform: true }))).toBeNull();
    expect(mandatorNoticeState(base({ email: true, platform: true }))).toBe('pending');
    expect(mandatorNoticeState(base(undefined))).toBe('pending');
  });

  it('紀錄缺任何一項（文字版本、選擇時間、選的人）都不算', () => {
    for (const key of ['textVersion', 'chosenAt', 'partyId', 'email'] as const) {
      const { [key]: _omit, ...rest } = RECORDED;
      void _omit;
      expect(recordedMandatorChoice(base(rest))).toBeNull();
    }
  });

  it('委託人是代辦帳號：不問這一題，契約以郵寄通知', () => {
    expect(mandatorNoticeState(base(undefined, 'owner-01jtest@proxy.invalid'))).toBe('proxy');
    expect(mandatorNoticeState(base(RECORDED, 'owner-01jtest@proxy.invalid'))).toBe('proxy');
  });

  it('範本 v2 以下沒有這一題', () => {
    expect(mandatorNoticeState({ ...base(undefined), templateVersion: 2 })).toBe('not_applicable');
  });

  it('拿掉業者代勾的舊勾選，委託人自己選的保留', () => {
    const legacy = withoutUnrecordedMandatorTicks(base({ email: true, platform: true }));
    expect(legacy.managementTerms?.electronicNotice).toEqual({ mandatary: { email: true, platform: false } });
    expect(withoutUnrecordedMandatorTicks(base(RECORDED)).managementTerms?.electronicNotice?.mandator).toEqual(RECORDED);
    const none = base(undefined);
    expect(withoutUnrecordedMandatorTicks(none)).toBe(none);
  });
});

describe('委託人送來的選擇', () => {
  it('兩項都要選同意或不同意，文字版本必須是現行版', () => {
    expect(parseMandatorNoticeInput({ email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION })).toEqual({
      ok: true,
      value: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION },
    });
    expect(parseMandatorNoticeInput({ email: true, textVersion: MANDATOR_NOTICE_TEXT_VERSION })).toMatchObject({ ok: false, code: 'notice_choice_required' });
    expect(parseMandatorNoticeInput({ email: 'yes', platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION })).toMatchObject({ ok: false, code: 'notice_choice_required' });
    expect(parseMandatorNoticeInput({ email: true, platform: true, textVersion: MANDATOR_NOTICE_TEXT_VERSION + 1 })).toMatchObject({ ok: false, code: 'notice_stale' });
    expect(parseMandatorNoticeInput({ email: true, platform: true })).toMatchObject({ ok: false, code: 'notice_stale' });
  });

  it('多帶的鍵（選的人、時間）一律丟掉，由資料庫寫', () => {
    const parsed = parseMandatorNoticeInput({ email: false, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION, partyId: 'X', chosenAt: '1999-01-01' });
    expect(parsed).toEqual({ ok: true, value: { email: false, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } });
  });
});
