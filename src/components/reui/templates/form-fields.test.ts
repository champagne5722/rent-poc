import { describe, expect, it } from 'vitest';
import { blurValue, changeValue, fieldError, firstErrorName, formErrors, isDirty, recheckErrors, settleSubmit, visibleFields, type FormGroupDef } from './form-fields';

// 表單版型的欄位規則（#1354）：欄位以定義傳入，必填、格式、成對與清除下層欄位都由定義決定，換一頁表單只換定義。

const GROUPS: FormGroupDef[] = [
  {
    id: 'basic',
    title: '基本資料',
    rows: [
      [{ kind: 'text', name: 'name', label: '名稱', required: '請輸入名稱' }],
      [
        { kind: 'select', name: 'city', label: '縣市', required: '請選縣市', options: [{ value: 'A', label: '臺北市' }], clears: ['town'] },
        { kind: 'select', name: 'town', label: '鄉鎮市區', required: '請選鄉鎮市區', options: (v) => (v.city ? [{ value: '02', label: '大安區' }] : []), disabled: (v) => !v.city },
      ],
      [{ kind: 'text', name: 'no', label: '建號', pattern: { regex: /^\d{1,5}$/, message: '建號為 1 到 5 位數字' } }],
      [
        { kind: 'number', name: 'lat', label: '緯度', min: -90, max: 90, pairedWith: { name: 'lng', message: '請同時填' } },
        { kind: 'number', name: 'lng', label: '經度', min: -180, max: 180, pairedWith: { name: 'lat', message: '請同時填' } },
      ],
      [{ kind: 'text', name: 'source', label: '來源', required: '請選來源', hidden: (v) => v.city !== 'A' }],
    ],
  },
];

describe('欄位的錯誤', () => {
  it('必填沒填時回定義的訊息；只有空白也算沒填', () => {
    expect(fieldError(GROUPS, 'name', { name: '  ' })).toBe('請輸入名稱');
    expect(fieldError(GROUPS, 'name', { name: '溫馨兩房' })).toBeNull();
  });

  it('有填才檢查格式', () => {
    expect(fieldError(GROUPS, 'no', { no: '' })).toBeNull();
    expect(fieldError(GROUPS, 'no', { no: '12a' })).toBe('建號為 1 到 5 位數字');
    expect(fieldError(GROUPS, 'no', { no: '1234' })).toBeNull();
  });

  it('成對的欄位：另一格有填、這格沒填時擋下', () => {
    expect(fieldError(GROUPS, 'lng', { lat: '25.03' })).toBe('請同時填');
    expect(fieldError(GROUPS, 'lat', { lat: '25.03' })).toBeNull();
    expect(fieldError(GROUPS, 'lng', {})).toBeNull();
  });

  it('看不到的欄位不檢查', () => {
    expect(fieldError(GROUPS, 'source', {})).toBeNull();
    expect(fieldError(GROUPS, 'source', { city: 'A' })).toBe('請選來源');
    expect(visibleFields(GROUPS, {}).map((f) => f.name)).not.toContain('source');
  });

  it('送出時一次檢查所有欄位，第一個錯的欄位照畫面上的順序', () => {
    const errors = formErrors(GROUPS, { lat: '1' });
    expect(errors).toEqual({ name: '請輸入名稱', city: '請選縣市', town: '請選鄉鎮市區', lng: '請同時填' });
    expect(firstErrorName(GROUPS, errors)).toBe('name');
    expect(firstErrorName(GROUPS, { lng: 'x', city: 'y' })).toBe('city');
    expect(firstErrorName(GROUPS, {})).toBeNull();
  });
});

describe('欄位的值', () => {
  it('換了上層的選項，清掉下層的值', () => {
    expect(changeValue(GROUPS, { city: 'A', town: '02' }, 'city', 'F')).toEqual({ city: 'F', town: '' });
    expect(changeValue(GROUPS, { city: 'A', town: '02' }, 'name', 'x')).toEqual({ city: 'A', town: '02', name: 'x' });
  });

  it('數字欄位離開時收在上下限內，和正式頁的數字欄位相同；不是數字時清空', () => {
    expect(blurValue(GROUPS, 'lat', '120')).toBe('90');
    expect(blurValue(GROUPS, 'lat', '-95.5')).toBe('-90');
    expect(blurValue(GROUPS, 'lat', '25.033')).toBe('25.033');
    expect(blurValue(GROUPS, 'lat', 'abc')).toBe('');
    expect(blurValue(GROUPS, 'lat', '')).toBe('');
    expect(blurValue(GROUPS, 'name', ' 文字 ')).toBe(' 文字 ');
  });

  it('和一開始的值不同時算有未存的內容', () => {
    expect(isDirty({ type: '整層住家' }, { type: '整層住家', name: '' })).toBe(false);
    expect(isDirty({ type: '整層住家' }, { type: '套房' })).toBe(true);
    expect(isDirty({}, { name: 'x' })).toBe(true);
  });
});

describe('離開欄位時重新檢查', () => {
  it('檢查離開的那一欄，已經顯示錯誤的欄位一起重新檢查；沒有錯了就清掉', () => {
    const prev = { name: '請輸入名稱', lng: '請同時填' };
    // 名稱填了：名稱的錯誤消失，經度還缺
    expect(recheckErrors(GROUPS, prev, 'name', { name: '溫馨兩房', lat: '1' })).toEqual({ lng: '請同時填' });
    // 離開沒填的必填欄位才出現錯誤；還沒離開的欄位沒有錯誤
    expect(recheckErrors(GROUPS, {}, 'name', {})).toEqual({ name: '請輸入名稱' });
  });
});

describe('送出的收尾', () => {
  it('成功或失敗都把結果交給收尾，再回傳', async () => {
    const seen: unknown[] = [];
    await settleSubmit(async () => ({ kind: 'done' as const, href: '/x' }), (r) => seen.push(r));
    await settleSubmit(async () => ({ kind: 'failed' as const, message: '原因' }), (r) => seen.push(r));
    expect(seen).toEqual([{ kind: 'done', href: '/x' }, { kind: 'failed', message: '原因' }]);
  });

  it('送出拋出例外時，收尾仍然執行（按鈕不會永遠停用），例外照樣往外拋', async () => {
    const seen: unknown[] = [];
    await expect(
      settleSubmit(
        async () => {
          throw new Error('連線中斷');
        },
        (r) => seen.push(r),
      ),
    ).rejects.toThrow('連線中斷');
    expect(seen).toEqual([null]);
  });
});

describe('欄位之間的規則（#1468）', () => {
  const RULES: FormGroupDef[] = [
    {
      id: 'money',
      description: '押金最高二個月租金。',
      rows: [
        [{ kind: 'number', name: 'rent', label: '月租金' }],
        [{ kind: 'number', name: 'deposit', label: '押金', check: (v) => (Number(v.deposit) > Number(v.rent) * 2 ? '押金最高不得超過二個月租金的總額' : null) }],
        [{ kind: 'checks', name: 'ways', label: '方式', options: [{ value: 'email', label: '電子郵件信箱' }, { value: 'sms', label: '手機簡訊' }] }],
      ],
    },
  ];

  it('有填才跑 check，回它的訊息', () => {
    expect(fieldError(RULES, 'deposit', { rent: '10000', deposit: '' })).toBeNull();
    expect(fieldError(RULES, 'deposit', { rent: '10000', deposit: '30000' })).toBe('押金最高不得超過二個月租金的總額');
    expect(fieldError(RULES, 'deposit', { rent: '10000', deposit: '20000' })).toBeNull();
  });

  it('改了月租金，已顯示的押金錯誤跟著重新檢查', () => {
    expect(recheckErrors(RULES, { deposit: '押金最高不得超過二個月租金的總額' }, 'rent', { rent: '20000', deposit: '30000' })).toEqual({});
  });
});
