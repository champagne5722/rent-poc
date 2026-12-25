import { describe, expect, it } from 'vitest';
import type { LeasePartyContact } from '../types';
import { FILLED_LESSEE_CONTACT, FILLED_LESSOR_CONTACT } from './fixtures';
import {
  LEASE_PARTY_CONTACT_PROFILE,
  PARTY_CONTACT_LABELS as L,
  partyContactIssues,
  partyContactInputError,
  normalizePartyContact,
  partyContactProfileOf,
  settleLesseeContact,
  type LesseeContactFields,
  withoutLesseeContact,
} from './terms';

// 當事人的地址與電話（公告第二十三點）：送簽前的缺漏與存草稿的形狀檢查（#1337）。

describe('partyContactProfileOf：哪些合約類型收', () => {
  it('住宅租賃每個版本都收；包租 v6 起、轉租 v5 起收（#1317）；其他合約不收', () => {
    for (const templateVersion of [undefined, 6, 7]) expect(partyContactProfileOf('lease', { templateVersion })).toBe(LEASE_PARTY_CONTACT_PROFILE);
    expect(partyContactProfileOf('master_lease', { templateVersion: 6 })).toEqual({ point: 23, at: 'terms' });
    expect(partyContactProfileOf('sublease', { templateVersion: 5 })).toEqual({ point: 24, at: 'terms' });
    expect(partyContactProfileOf('master_lease', { templateVersion: 5 })).toBeNull();
    expect(partyContactProfileOf('sublease', { templateVersion: 4 })).toBeNull();
    for (const type of ['management', 'letting_mandate'] as const) expect(partyContactProfileOf(type, { templateVersion: 99 })).toBeNull();
  });
});

describe('送簽前的缺漏', () => {
  const issues = (partyA: LeasePartyContact | undefined, partyB: LeasePartyContact | undefined) => partyContactIssues({ partyA, partyB });

  it('全部填好沒有缺漏', () => {
    expect(issues(FILLED_LESSOR_CONTACT, FILLED_LESSEE_CONTACT)).toEqual([]);
  });

  it('全部沒填：承租人在前、出租人在後（公告第二十三點（一）承租人、（二）出租人），每人三項', () => {
    expect(issues(undefined, undefined)).toEqual([
      L.lessee.registeredAddress.person,
      L.lessee.mailingAddress,
      L.lessee.phone,
      L.lessor.registeredAddress.person,
      L.lessor.mailingAddress,
      L.lessor.phone,
    ]);
  });

  it('公司：標籤換成營業登記地址，通訊地址與電話一樣要填（公司也要印通訊地址）', () => {
    expect(issues({ kind: 'company' }, undefined)).toEqual([
      L.lessee.registeredAddress.person,
      L.lessee.mailingAddress,
      L.lessee.phone,
      L.lessor.registeredAddress.company,
      L.lessor.mailingAddress,
      L.lessor.phone,
    ]);
    expect(L.lessor.registeredAddress.company).toBe('出租人營業登記地址');
    expect(L.lessee.registeredAddress.person).toBe('承租人戶籍地址');
  });

  it('只有空白算沒填；通訊地址和戶籍地址相同時兩格都要有值（同戶籍地址是畫面的輔助，後端只認實際地址）', () => {
    expect(issues({ ...FILLED_LESSOR_CONTACT, mailingAddress: '  ' }, FILLED_LESSEE_CONTACT)).toEqual([L.lessor.mailingAddress]);
  });
});

describe('存草稿的形狀檢查', () => {
  it.each([
    ['不是物件', [], '出租人的聯絡資料格式有誤'],
    ['不認得的欄位', { hacked: 'x' }, '出租人的聯絡資料有不認得的欄位'],
    ['個人或公司不認得', { kind: 'trust' }, '出租人的個人或公司選項有誤'],
    ['戶籍地址太長', { registeredAddress: '字'.repeat(201) }, '出租人的戶籍地址最多 200 字'],
    ['通訊地址不是文字', { mailingAddress: 5 }, '出租人的通訊地址必須是文字'],
    ['電話格式', { phone: 'abc' }, '出租人的聯絡電話格式有誤'],
    ['電話太短', { phone: '123' }, '出租人的聯絡電話格式有誤'],
  ])('%s：回說明', (_name, value, error) => {
    expect(partyContactInputError(value, 'party_a')).toBe(error);
  });

  it('承租人的說明用承租人的稱謂；公司的地址欄用營業登記地址', () => {
    expect(partyContactInputError({ phone: 'abc' }, 'party_b')).toBe('承租人的聯絡電話格式有誤');
    expect(partyContactInputError({ kind: 'company', registeredAddress: '字'.repeat(201) }, 'party_b')).toBe('承租人的營業登記地址最多 200 字');
  });

  it('沒有值、null、空物件、全部填好、欄位清成 null 都通過', () => {
    for (const ok of [undefined, null, {}, FILLED_LESSOR_CONTACT, { phone: null, kind: null }, { phone: '' }]) expect(partyContactInputError(ok, 'party_a')).toBeNull();
  });
});

describe('更換承租人時清掉承租人的聯絡資料', () => {
  it('地址、電話、個人或公司都清掉；出租人的聯絡資料與其他欄位不動', () => {
    const fields = { landlordName: '王大明', partyA: FILLED_LESSOR_CONTACT, partyB: FILLED_LESSEE_CONTACT };
    const next = withoutLesseeContact(fields);
    expect('partyB' in next).toBe(false);
    expect(next.partyA).toBe(FILLED_LESSOR_CONTACT);
    expect(next.landlordName).toBe('王大明');
    expect(fields.partyB).toBe(FILLED_LESSEE_CONTACT);
  });

  it('沒有 partyB 的欄位原樣回傳', () => {
    const fields = { partyA: FILLED_LESSOR_CONTACT };
    expect(withoutLesseeContact(fields)).toBe(fields);
  });
});

/** 只看整理後的欄位。 */
const settledFields = <F extends LesseeContactFields>(stored: F, next: F): F => settleLesseeContact(stored, next).fields;

describe('草稿存檔時承租人換成另一個人', () => {
  const stored = { tenantEmail: 'a@example.com', partyB: FILLED_LESSEE_CONTACT };

  it('Email 換成另一個、聯絡資料原封不動：清掉；同時給了新的聯絡資料：用新的', () => {
    expect('partyB' in settledFields(stored, { tenantEmail: 'b@example.com', partyB: { ...FILLED_LESSEE_CONTACT } })).toBe(false);
    const fresh = { phone: '0987654321' };
    expect(settledFields(stored, { tenantEmail: 'b@example.com', partyB: fresh }).partyB).toBe(fresh);
  });

  it('Email 沒換（含大小寫與前後空白不同）、沒有舊的聯絡資料：原樣', () => {
    const same = { tenantEmail: ' A@Example.com ', partyB: FILLED_LESSEE_CONTACT };
    expect(settledFields(stored, same)).toBe(same);
    const none = { tenantEmail: 'b@example.com' };
    expect(settledFields({ tenantEmail: 'a@example.com' }, none)).toBe(none);
  });
});

describe('換成另一位承租人時逐項比對（#1337 第 3、4 項）', () => {
  const stored = { tenantEmail: 'a@example.com', partyB: { kind: 'company', ...FILLED_LESSEE_CONTACT } as LeasePartyContact };
  const NEW_PHONE = '0987-654-321';

  it('只改電話：和存著的相同的地址清掉，新填的電話留下，前一位的地址不印進新承租人的契約', () => {
    const next = settledFields(stored, { tenantEmail: 'b@example.com', partyB: { ...stored.partyB, phone: NEW_PHONE } });
    expect(next.partyB).toEqual({ kind: 'company', phone: NEW_PHONE });
  });

  it('只改一個地址：另一個地址與電話清掉', () => {
    const next = settledFields(stored, { tenantEmail: 'b@example.com', partyB: { ...stored.partyB, mailingAddress: '新北市（示範）新店區測試路 9 號' } });
    expect(next.partyB).toEqual({ kind: 'company', mailingAddress: '新北市（示範）新店區測試路 9 號' });
  });

  it('三項都沒有新填的：個人或公司的選擇也一起清掉', () => {
    const next = settledFields(stored, { tenantEmail: 'b@example.com', partyB: { ...stored.partyB } });
    expect('partyB' in next).toBe(false);
  });

  it('三項裡有新填的、個人或公司也改了：用請求的值', () => {
    const next = settledFields(stored, { tenantEmail: 'b@example.com', partyB: { ...stored.partyB, kind: 'person', phone: NEW_PHONE } });
    expect(next.partyB).toEqual({ kind: 'person', phone: NEW_PHONE });
  });

  it('比較時前後空白不算不同', () => {
    const next = settledFields(stored, { tenantEmail: 'b@example.com', partyB: { ...stored.partyB, registeredAddress: ` ${stored.partyB.registeredAddress} `, phone: NEW_PHONE } });
    expect(next.partyB).toEqual({ kind: 'company', phone: NEW_PHONE });
  });

  it('原本沒有 Email、後來才填：不算換人，已填的地址電話保留', () => {
    const blank = { tenantEmail: '', partyB: FILLED_LESSEE_CONTACT };
    const next = { tenantEmail: 'b@example.com', partyB: { ...FILLED_LESSEE_CONTACT } };
    expect(settledFields(blank, next)).toBe(next);
  });
});

describe('Email 變空白不算換人，記下原本的 Email（#1337 第二段 B1）', () => {
  const A = 'a@example.com';
  const stored: LesseeContactFields = { tenantEmail: A, partyB: FILLED_LESSEE_CONTACT };

  it('A 存成空白：資料留著，記下原本的 Email', () => {
    const { fields, cleared } = settleLesseeContact(stored, { tenantEmail: '', partyB: { ...FILLED_LESSEE_CONTACT } });
    expect(fields).toEqual({ tenantEmail: '', partyB: FILLED_LESSEE_CONTACT, partyBEmail: A });
    expect(cleared).toBe(false);
  });

  it('空白期間再存一次（Email 仍空白）：記著的 Email 不變，請求帶的 partyBEmail 丟掉', () => {
    const blank: LesseeContactFields = { tenantEmail: '', partyB: FILLED_LESSEE_CONTACT, partyBEmail: A };
    const { fields } = settleLesseeContact(blank, { tenantEmail: '', partyB: { ...FILLED_LESSEE_CONTACT }, partyBEmail: 'forged@example.com' });
    expect(fields.partyBEmail).toBe(A);
  });

  it('空白之後改回 A（含大小寫與空白不同）：資料保留，拿掉記著的 Email', () => {
    const blank: LesseeContactFields = { tenantEmail: '', partyB: FILLED_LESSEE_CONTACT, partyBEmail: A };
    const { fields, cleared } = settleLesseeContact(blank, { tenantEmail: ` ${A.toUpperCase()} `, partyB: { ...FILLED_LESSEE_CONTACT }, partyBEmail: A });
    expect(fields.partyB).toEqual(FILLED_LESSEE_CONTACT);
    expect('partyBEmail' in fields).toBe(false);
    expect(cleared).toBe(false);
  });

  it('空白之後填另一位 C：照換人的規則逐項清（只改電話時地址清掉），拿掉記著的 Email，回報清過', () => {
    const blank: LesseeContactFields = { tenantEmail: '', partyB: FILLED_LESSEE_CONTACT, partyBEmail: A };
    const { fields, cleared } = settleLesseeContact(blank, { tenantEmail: 'c@example.com', partyB: { ...FILLED_LESSEE_CONTACT, phone: '0987654321' } });
    expect(fields.partyB).toEqual({ phone: '0987654321' });
    expect('partyBEmail' in fields).toBe(false);
    expect(cleared).toBe(true);
  });

  it('空白之後填 C、資料原封不動：整個 partyB 拿掉，回報清過', () => {
    const blank: LesseeContactFields = { tenantEmail: '', partyB: FILLED_LESSEE_CONTACT, partyBEmail: A };
    const { fields, cleared } = settleLesseeContact(blank, { tenantEmail: 'c@example.com', partyB: { ...FILLED_LESSEE_CONTACT } });
    expect('partyB' in fields).toBe(false);
    expect(cleared).toBe(true);
  });

  it('從來沒有 Email 的草稿第一次填：不算換人，資料保留', () => {
    const none: LesseeContactFields = { tenantEmail: '', partyB: FILLED_LESSEE_CONTACT };
    const next: LesseeContactFields = { tenantEmail: 'c@example.com', partyB: { ...FILLED_LESSEE_CONTACT } };
    const { fields, cleared } = settleLesseeContact(none, next);
    expect(fields).toBe(next);
    expect(cleared).toBe(false);
  });

  it('既有的舊草稿存檔、內容沒變：回傳原物件，不多記任何鍵', () => {
    const next: LesseeContactFields = { tenantEmail: '', partyB: { ...FILLED_LESSEE_CONTACT } };
    expect(settleLesseeContact({ tenantEmail: '', partyB: FILLED_LESSEE_CONTACT }, next).fields).toBe(next);
    const same: LesseeContactFields = { tenantEmail: A, partyB: { ...FILLED_LESSEE_CONTACT } };
    expect(settleLesseeContact(stored, same).fields).toBe(same);
  });

  it('沒有聯絡資料可護：Email 存成空白時不記 Email；空白期間資料被清掉後也拿掉記著的 Email', () => {
    expect('partyBEmail' in settleLesseeContact({ tenantEmail: A }, { tenantEmail: '' }).fields).toBe(false);
    const blank: LesseeContactFields = { tenantEmail: '', partyB: FILLED_LESSEE_CONTACT, partyBEmail: A };
    expect('partyBEmail' in settleLesseeContact(blank, { tenantEmail: '' }).fields).toBe(false);
  });

  it('換成另一位（A 直接改 C）：回報清過；資料請求自己都換成新填的就沒有清', () => {
    expect(settleLesseeContact(stored, { tenantEmail: 'c@example.com', partyB: { ...FILLED_LESSEE_CONTACT } }).cleared).toBe(true);
    const fresh = { registeredAddress: '新的戶籍', mailingAddress: '新的通訊', phone: '0900111222' };
    expect(settleLesseeContact(stored, { tenantEmail: 'c@example.com', partyB: fresh }).cleared).toBe(false);
  });
});

// #1492 第 9 項：先填新承租人的地址電話、後填 Email，分兩次存也以新填的為準。
describe('Email 空白期間新填的地址電話屬於新的人（#1492）', () => {
  const A = 'a@example.com';
  const C = 'c@example.com';
  const NEW = { registeredAddress: '新的戶籍', mailingAddress: '新的通訊', phone: '0900111222' };
  const stored: LesseeContactFields = { tenantEmail: A, partyB: FILLED_LESSEE_CONTACT };
  /** 依序存檔，回最後一次的結果。每一次都以前一次的結果為存著的。 */
  const saveAll = (...saves: LesseeContactFields[]) => saves.reduce((last, next) => settleLesseeContact(last.fields, next), { fields: stored, cleared: false });

  it('空白期間換成 C 的地址電話，再填 C 的 Email：C 的資料全部留下，沒有清掉前一位的資料', () => {
    const blank = saveAll({ tenantEmail: '', partyB: NEW });
    expect(blank.fields).toEqual({ tenantEmail: '', partyB: NEW, partyBEmail: A, partyBNewItems: ['registeredAddress', 'mailingAddress', 'phone'] });
    expect(saveAll({ tenantEmail: '', partyB: NEW }, { tenantEmail: C, partyB: NEW })).toEqual({ fields: { tenantEmail: C, partyB: NEW }, cleared: false });
  });

  it('分好幾次存、只換了電話：電話留下，空白之前就有而沒改過的地址清掉，回報清過', () => {
    const partyB = { ...FILLED_LESSEE_CONTACT, phone: NEW.phone };
    const result = saveAll({ tenantEmail: '', partyB: { ...FILLED_LESSEE_CONTACT } }, { tenantEmail: '', partyB }, { tenantEmail: '', partyB }, { tenantEmail: C, partyB });
    expect(result).toEqual({ fields: { tenantEmail: C, partyB: { phone: NEW.phone } }, cleared: true });
  });

  it('填回原本的 Email：空白期間新填的與原本的全部保留，記錄拿掉', () => {
    const partyB = { ...FILLED_LESSEE_CONTACT, phone: NEW.phone };
    expect(saveAll({ tenantEmail: '', partyB }, { tenantEmail: A, partyB })).toEqual({ fields: { tenantEmail: A, partyB }, cleared: false });
  });

  it('空白期間新填的又清空：不再算新填的', () => {
    const partyB = { ...FILLED_LESSEE_CONTACT, phone: NEW.phone };
    const { phone: _phone, ...withoutPhone } = partyB; // eslint-disable-line @typescript-eslint/no-unused-vars
    expect(saveAll({ tenantEmail: '', partyB }, { tenantEmail: '', partyB: withoutPhone }).fields).not.toHaveProperty('partyBNewItems');
  });

  it('請求自己帶的記錄丟掉，以存著的為準', () => {
    const forged: LesseeContactFields = { tenantEmail: '', partyB: { ...FILLED_LESSEE_CONTACT }, partyBNewItems: ['phone'] };
    expect(settleLesseeContact(stored, forged).fields).not.toHaveProperty('partyBNewItems');
    expect(settleLesseeContact(stored, { ...forged, tenantEmail: C }).fields).toEqual({ tenantEmail: C });
  });
});

describe('格式不對的 Email 和空白同樣處理（#1492）', () => {
  const A = 'a@example.com';
  const stored: LesseeContactFields = { tenantEmail: A, partyB: FILLED_LESSEE_CONTACT };

  it.each(['abc@', 'abc', '@example.com', 'a b@example.com'])('A 存成「%s」：不算換人，資料留著，記下 A；之後改回 A 全部保留、填 C 才清', (typing) => {
    const half = settleLesseeContact(stored, { tenantEmail: typing, partyB: { ...FILLED_LESSEE_CONTACT } });
    expect(half).toEqual({ fields: { tenantEmail: typing, partyB: FILLED_LESSEE_CONTACT, partyBEmail: A }, cleared: false });
    expect(settleLesseeContact(half.fields, { tenantEmail: A, partyB: { ...FILLED_LESSEE_CONTACT } })).toEqual({ fields: stored, cleared: false });
    expect(settleLesseeContact(half.fields, { tenantEmail: 'c@example.com', partyB: { ...FILLED_LESSEE_CONTACT } })).toEqual({ fields: { tenantEmail: 'c@example.com' }, cleared: true });
  });

  it('從來沒有合格 Email 的草稿：第一次填好不算換人', () => {
    const next: LesseeContactFields = { tenantEmail: A, partyB: { ...FILLED_LESSEE_CONTACT } };
    expect(settleLesseeContact({ tenantEmail: 'abc@', partyB: FILLED_LESSEE_CONTACT }, next)).toEqual({ fields: next, cleared: false });
  });
});

it('只有「個人或公司」、換人時被清掉：回報清過，前端才會重讀（#1492）', () => {
  expect(settleLesseeContact({ tenantEmail: 'a@example.com', partyB: { kind: 'company' } }, { tenantEmail: 'c@example.com', partyB: { kind: 'company' } })).toEqual({ fields: { tenantEmail: 'c@example.com' }, cleared: true });
});

describe('整理存檔的值', () => {
  it('去掉 null 與空字串、前後空白；全部清空時回空物件', () => {
    expect(normalizePartyContact({ kind: null, registeredAddress: ' 臺北市 ', mailingAddress: '', phone: undefined })).toEqual({ registeredAddress: '臺北市' });
    expect(normalizePartyContact({ phone: '' })).toEqual({});
  });
});
