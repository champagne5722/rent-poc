import { describe, expect, it } from 'vitest';
import {
  effectiveVerifyMethods,
  findPhoneProblems,
  parseSignerVerification,
  phoneProblemMessage,
  redactPhones,
  signerVerificationFromEnv,
  toVerifySource,
} from './verification';

describe('簽署人驗證設定的讀取', () => {
  it.each([[undefined], [''], ['   ']])('沒設（%s）是空清單，代表不驗證', (raw) => {
    expect(parseSignerVerification(raw)).toEqual([]);
  });

  it.each([
    ['sms', ['sms']],
    ['email', ['email']],
    ['email,sms', ['email', 'sms']],
    [' sms , email ', ['sms', 'email']],
  ])('%s', (raw, expected) => {
    expect(parseSignerVerification(raw)).toEqual(expected);
  });

  it.each([['twca_mid'], ['sms,twca_mid'], ['SMS'], ['sms,,email'], ['sms;email']])(
    '不支援的值「%s」丟例外，設定寫錯時不得退回不驗證',
    (raw) => {
      expect(() => parseSignerVerification(raw)).toThrow(/SIGNER_VERIFICATION/);
    },
  );

  it('重複的驗證方式丟例外', () => {
    expect(() => parseSignerVerification('sms,sms')).toThrow('重複');
  });

  it('從環境變數 SIGNER_VERIFICATION 讀取', () => {
    expect(signerVerificationFromEnv({ SIGNER_VERIFICATION: 'sms' })).toEqual(['sms']);
    expect(signerVerificationFromEnv({})).toEqual([]);
  });

  it('全域開關 DOTTEDSIGN_VERIFY_SIGNERS 與這份設定分開：開關不影響設定的值', () => {
    expect(signerVerificationFromEnv({ DOTTEDSIGN_VERIFY_SIGNERS: '1' })).toEqual([]);
  });
});

describe('effectiveVerifyMethods', () => {
  it('席位沒有覆寫時用設定，有覆寫時用覆寫，覆寫不改動設定', () => {
    const configured = ['sms'] as const;
    expect(effectiveVerifyMethods({}, configured)).toEqual(['sms']);
    expect(effectiveVerifyMethods({ verifyMethods: [] }, configured)).toEqual(['sms']);
    expect(effectiveVerifyMethods({ verifyMethods: ['email'] }, configured)).toEqual(['email']);
    expect(configured).toEqual(['sms']);
  });

  it('設定是空清單，席位也沒有覆寫：不驗證，沒有退回 email', () => {
    expect(effectiveVerifyMethods({}, [])).toEqual([]);
  });
});

describe('toVerifySource（區碼加號碼，格式待前置驗證確認）', () => {
  it.each([
    ['0912345678', '+886912345678'],
    ['0912-345-678', '+886912345678'],
    ['0912 345 678', '+886912345678'],
    ['+886912345678', '+886912345678'],
    ['+81 90-1234-5678', '+819012345678'],
  ])('%s → %s', (phone, expected) => {
    expect(toVerifySource(phone)).toBe(expected);
  });

  it.each([[''], ['12345'], ['0212345678'], ['886912345678'], ['+0912345678'], ['abc'], ['09123456789']])('不接受「%s」', (phone) => {
    expect(toVerifySource(phone)).toBeNull();
  });
});

describe('findPhoneProblems', () => {
  it('只檢查驗證方式含 sms 的簽署人，依簽署順序回傳序號', () => {
    expect(
      findPhoneProblems([
        { role: 'party_b', verifyMethods: ['email'] },
        { role: 'party_a', verifyMethods: ['sms'] },
        { role: 'practitioner', verifyMethods: ['sms'], phone: '12' },
        { role: 'party_a', verifyMethods: ['sms'], phone: '0912345678' },
        { role: 'party_b' },
      ]),
    ).toEqual([
      { index: 1, role: 'party_a', kind: 'missing' },
      { index: 2, role: 'practitioner', kind: 'invalid' },
    ]);
  });

  it('訊息寫簽署角色與序號，不含號碼', () => {
    const message = phoneProblemMessage([
      { index: 0, role: 'party_b', kind: 'missing' },
      { index: 2, role: 'practitioner', kind: 'invalid' },
    ]);
    expect(message).toContain('第 1 位簽署人（角色 party_b）沒有手機號碼');
    expect(message).toContain('第 3 位簽署人（角色 practitioner）的手機號碼格式不正確');
    expect(message).toContain('不會自動改成不驗證');
  });
});

describe('redactPhones', () => {
  it('移除原值、去除分隔符號的值、區碼格式與不含加號的區碼格式', () => {
    const text = 'bad 0912-345-678, 0912345678, +886912345678, 886912345678 end';
    const result = redactPhones(text, [{ phone: '0912-345-678' }]);
    expect(result).not.toMatch(/345-?678|912345678/);
    expect(result).toContain('end');
  });

  it('沒有手機號碼時原樣回傳', () => {
    expect(redactPhones('abc', [{}, { phone: undefined }])).toBe('abc');
  });
});
