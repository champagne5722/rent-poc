// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseMandatorContact as serverParse } from '@/lib/case-store/mandator-contact';
import {
  ADDRESS_MAX,
  MANDATOR_CONTACT_KEYS,
  MANDATOR_CONTACT_MESSAGES,
  mandatorContactFieldIssue,
  parseMandatorContact,
} from './mandator-contact-rules';

// 委託人三個欄位的規則（MIL-212 畫面段乙，補丁三）。伺服器與表單共用同一份，這裡守住行為不變。

const GOOD = { registeredAddress: '台北市中正區仁愛路一段 1 號', mailingAddress: '新北市板橋區文化路一段 2 號', phone: '0912-345-678' };

describe('parseMandatorContact', () => {
  it('伺服器匯出的函式就是規則檔的函式', () => {
    expect(serverParse).toBe(parseMandatorContact);
  });

  it('三欄都填對時通過，前後空白去掉，多的鍵丟掉', () => {
    const result = parseMandatorContact({ ...GOOD, registeredAddress: `  ${GOOD.registeredAddress}  `, extra: 'x' });
    expect(result).toEqual({ ok: true, value: GOOD });
  });

  const failures: [string, unknown, string][] = [
    ['不是物件', 'abc', MANDATOR_CONTACT_MESSAGES.badBody],
    ['null', null, MANDATOR_CONTACT_MESSAGES.badBody],
    ['陣列', [], MANDATOR_CONTACT_MESSAGES.badBody],
    ['缺戶籍地址', { ...GOOD, registeredAddress: undefined }, MANDATOR_CONTACT_MESSAGES.required],
    ['通訊地址只有空白', { ...GOOD, mailingAddress: '   ' }, MANDATOR_CONTACT_MESSAGES.required],
    ['電話不是字串', { ...GOOD, phone: 912345678 }, MANDATOR_CONTACT_MESSAGES.required],
    ['戶籍地址太長', { ...GOOD, registeredAddress: '字'.repeat(ADDRESS_MAX + 1) }, MANDATOR_CONTACT_MESSAGES.addressTooLong],
    ['通訊地址太長', { ...GOOD, mailingAddress: '字'.repeat(ADDRESS_MAX + 1) }, MANDATOR_CONTACT_MESSAGES.addressTooLong],
    ['電話太短', { ...GOOD, phone: '1234' }, MANDATOR_CONTACT_MESSAGES.phoneInvalid],
    ['電話含英文字母', { ...GOOD, phone: '09123abcde' }, MANDATOR_CONTACT_MESSAGES.phoneInvalid],
    ['電話太長', { ...GOOD, phone: '1'.repeat(31) }, MANDATOR_CONTACT_MESSAGES.phoneInvalid],
  ];
  it.each(failures)('擋下：%s', (_name, body, message) => {
    expect(parseMandatorContact(body)).toEqual({ ok: false, message });
  });

  it('地址剛好 200 字通過，電話允許 + - ( ) # 與空白', () => {
    expect(parseMandatorContact({ ...GOOD, registeredAddress: '字'.repeat(ADDRESS_MAX), phone: '+886 (2) 2345-6789#12' }).ok).toBe(true);
  });

  it('四句訊息的文字不變', () => {
    expect(MANDATOR_CONTACT_MESSAGES).toEqual({
      badBody: '請求內容格式有誤',
      required: '戶籍地址、通訊地址與聯絡電話都必須填寫',
      addressTooLong: '地址不得超過 200 個字',
      phoneInvalid: '聯絡電話格式有誤',
    });
  });
});

describe('mandatorContactFieldIssue（表單逐欄檢查）', () => {
  const cases: [string, (typeof MANDATOR_CONTACT_KEYS)[number], unknown, string | null][] = [
    ['地址正常', 'registeredAddress', GOOD.registeredAddress, null],
    ['地址空白', 'mailingAddress', '  ', MANDATOR_CONTACT_MESSAGES.required],
    ['地址未填', 'registeredAddress', undefined, MANDATOR_CONTACT_MESSAGES.required],
    ['地址太長', 'mailingAddress', '字'.repeat(ADDRESS_MAX + 1), MANDATOR_CONTACT_MESSAGES.addressTooLong],
    ['電話正常', 'phone', ' 0912-345-678 ', null],
    ['電話格式有誤', 'phone', 'call me', MANDATOR_CONTACT_MESSAGES.phoneInvalid],
  ];
  it.each(cases)('%s', (_name, key, value, expected) => {
    expect(mandatorContactFieldIssue(key, value)).toBe(expected);
  });

  it('逐欄結果與整份檢查一致', () => {
    for (const key of MANDATOR_CONTACT_KEYS) {
      for (const bad of ['', 'x'.repeat(ADDRESS_MAX + 1), '12']) {
        const whole = parseMandatorContact({ ...GOOD, [key]: bad });
        const field = mandatorContactFieldIssue(key, bad);
        expect(whole.ok).toBe(field === null);
      }
    }
  });
});
