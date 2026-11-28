// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ROSTER_FIELD, addRow, initialRosterForm, setApplicant, setPrintedOn, setType, updateRow, type RosterFormState } from '@/lib/ownership/roster-form';
import RosterEditor from './RosterEditor';

// 審核台的所有權部表單（MIL-223 畫面段）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查欄位、標籤與錯誤。
// blur 後才顯示錯誤的行為靠 touched 狀態，靜態輸出只能驗證「送出後全部顯示」與「沒送出時不顯示」。

function render(value: RosterFormState, extra: { errors?: Record<string, string>; submitted?: boolean; serverError?: { field: string; message: string } } = {}): string {
  return renderToStaticMarkup(
    createElement(RosterEditor, {
      value,
      onChange: () => undefined,
      errors: extra.errors ?? {},
      submitted: extra.submitted ?? false,
      serverError: extra.serverError ?? null,
      today: '2026-11-28',
    }),
  );
}

// antd 的選單自己會在佔位的元素上寫 style="visibility:visible"，不是這個專案寫的。檢查 inline style 時先去掉它。
const withoutSelectPlaceholderStyle = (html: string): string => html.replaceAll(' style="visibility:visible"', '');

const withType = (type: 'sole' | 'common' | 'joint', rows = 2): RosterFormState => {
  let s = setPrintedOn(setType(initialRosterForm(), type), '2026-11-20');
  while (type !== 'sole' && s.rows.length < rows) s = addRow(s);
  return s;
};

describe('RosterEditor：還沒選類型', () => {
  const html = render(initialRosterForm());

  it('有列印日期與三種類型，列印日期不得晚於今天', () => {
    expect(html).toContain('謄本列印日期');
    expect(html).toContain('max="2026-11-28"');
    expect(html).toContain('單獨所有');
    expect(html).toContain('分別共有');
    expect(html).toContain('公同共有');
  });

  it('選類型之前不出現各列', () => {
    expect(html).not.toContain('第 1 列');
    expect(html).not.toContain('新增一列');
  });

  it('列印日期的輸入框有關聯的標籤', () => {
    expect(html).toContain(`<label for="${ROSTER_FIELD.printedOn}">謄本列印日期</label>`);
    expect(html).toContain(`id="${ROSTER_FIELD.printedOn}"`);
  });
});

describe('RosterEditor：單獨所有', () => {
  const html = render(withType('sole'));

  it('只有一列，應有部分固定 1/1，不能新增或刪除', () => {
    expect(html).toContain('第 1 列');
    expect(html).not.toContain('第 2 列');
    expect(html).toContain('1/1（固定）');
    expect(html).not.toContain('新增一列');
    expect(html).not.toContain('刪除第');
  });

  it('沒有應有部分的輸入框，也沒有合計', () => {
    expect(html).not.toContain('的應有部分的分子');
    expect(html).not.toContain('role="status"');
  });

  it('申請人固定是這一列', () => {
    expect(html).toContain('申請人是這一列');
    expect(html).not.toContain('name="roster-applicant"');
  });

  it('原本單獨的登記名義人欄位不在這個元件裡', () => {
    expect(html).not.toContain('謄本上的登記名義人');
  });
});

describe('RosterEditor：分別共有', () => {
  const html = render(withType('common', 3));

  it('每一列有能分辨的名稱：第 n 列的遮罩姓名、登記次序、應有部分的分子與分母', () => {
    for (const n of [1, 2, 3]) {
      expect(html).toContain(`aria-label="第 ${n} 列的遮罩姓名"`);
      expect(html).toContain(`aria-label="第 ${n} 列的登記次序"`);
      expect(html).toContain(`aria-label="第 ${n} 列的應有部分的分子"`);
      expect(html).toContain(`aria-label="第 ${n} 列的應有部分的分母"`);
    }
  });

  it('每個輸入框的 id 對得到畫面上的標籤', () => {
    expect(html).toContain(`<label for="${ROSTER_FIELD.holder(0)}">遮罩姓名</label>`);
    expect(html).toContain(`id="${ROSTER_FIELD.holder(2)}"`);
    expect(html).toContain(`id="${ROSTER_FIELD.num(1)}"`);
    expect(html).toContain(`id="${ROSTER_FIELD.den(1)}"`);
  });

  it('申請人是同一組單選，每一列一個選項，能新增與刪除列', () => {
    expect(html.match(/name="roster-applicant"/g)).toHaveLength(3);
    expect(html).toContain('申請人是第 2 列');
    expect(html).toContain('新增一列');
    expect(html).toContain('刪除第 3 列');
  });

  it('輸入框不是 type=number，登記次序與應有部分用數字鍵盤', () => {
    expect(html).not.toContain('type="number"');
    expect(html).toContain('inputMode="numeric"');
  });

  it('合計即時顯示：各列都留白時說明推定均等', () => {
    expect(html).toContain('role="status"');
    expect(html).toContain('每人各 1/3');
  });

  it('合計即時顯示：填了之後寫出合計與差額', () => {
    let s = withType('common', 2);
    s = updateRow(s, 0, { num: '1', den: '2' });
    s = updateRow(s, 1, { num: '1', den: '4' });
    const out = render(s);
    expect(out).toContain('各列合計是 3/4，還差 1/4');
    expect(out).toContain('合計必須等於 1');
  });

  it('合計剛好是 1 時顯示「各列合計是 1」', () => {
    let s = withType('common', 3);
    s = s.rows.reduce((acc, _r, i) => updateRow(acc, i, { num: '1', den: '3' }), s);
    expect(render(s)).toContain('各列合計是 1。');
  });
});

describe('RosterEditor：公同共有', () => {
  it('說明應有部分得留白，留白時系統推定均等', () => {
    const html = render(withType('joint', 2));
    expect(html).toContain('應有部分得留白，留白時系統推定均等');
    expect(html).toContain('每人各 1/2');
  });
});

describe('RosterEditor：錯誤顯示', () => {
  const state = (() => {
    let s = withType('common', 2);
    s = updateRow(s, 1, { holder: 'A123456789' });
    return setApplicant(s, 0);
  })();
  const errors = { [ROSTER_FIELD.holder(1)]: '只填謄本上遮罩後的姓名，不得含證號。', [ROSTER_FIELD.printedOn]: '請填謄本的列印日期。' };

  it('還沒離開欄位也沒送出：不顯示錯誤，欄位不標記無效', () => {
    const html = render(state, { errors });
    expect(html).not.toContain('不得含證號');
    expect(html).not.toContain('aria-invalid');
  });

  it('送出後：錯誤顯示在那一列的欄位下，欄位標記無效並關聯錯誤文字', () => {
    const html = render(state, { errors, submitted: true });
    expect(html).toContain(`id="${ROSTER_FIELD.holder(1)}-error"`);
    expect(html).toContain('只填謄本上遮罩後的姓名，不得含證號。');
    expect(html).toContain(`aria-describedby="${ROSTER_FIELD.holder(1)}-error"`);
    expect(html).toContain('aria-invalid="true"');
    // 第 1 列的姓名沒有錯，不引用錯誤文字
    expect(html).not.toContain(`${ROSTER_FIELD.holder(0)}-error`);
  });

  it('route 回的錯誤一律顯示，不必等到送出', () => {
    const html = render(state, { serverError: { field: ROSTER_FIELD.holder(0), message: '第 1 列的登記名義人不可以含證號' } });
    expect(html).toContain('第 1 列的登記名義人不可以含證號');
  });

  it('沒有標申請人：錯誤在申請人那一組單選下', () => {
    const html = render(withType('common', 2), { errors: { [ROSTER_FIELD.applicant]: '請標出申請人是哪一列。' }, submitted: true });
    expect(html).toContain(`id="${ROSTER_FIELD.applicant}-error"`);
    expect(html).toContain('請標出申請人是哪一列。');
  });

  it('錯誤文字不只靠顏色：有文字，也不寫 inline style', () => {
    const html = render(state, { errors, submitted: true });
    expect(withoutSelectPlaceholderStyle(html)).not.toContain('style=');
  });
});

// ---------------------------------------------------------------------------
// 登記日期、原因發生日期、登記原因（MIL-237 畫面段）

describe('RosterEditor：登記資料的欄位', () => {
  const html = render(withType('common', 2));

  it('每一列有三個輸入，標籤用謄本上的名稱，id 對得到標籤', () => {
    for (const i of [0, 1]) {
      expect(html).toContain(`<label for="${ROSTER_FIELD.registeredOn(i)}">登記日期</label>`);
      expect(html).toContain(`<label for="${ROSTER_FIELD.causeOn(i)}">原因發生日期</label>`);
      expect(html).toContain(`<label for="${ROSTER_FIELD.reason(i)}">登記原因</label>`);
      expect(html).toContain(`id="${ROSTER_FIELD.registeredOn(i)}"`);
      expect(html).toContain(`id="${ROSTER_FIELD.causeOn(i)}"`);
      expect(html).toContain(`id="${ROSTER_FIELD.reason(i)}"`);
    }
  });

  it('重複的列用「第 n 列的…」當可存取名稱', () => {
    for (const n of [1, 2]) {
      expect(html).toContain(`aria-label="第 ${n} 列的登記日期"`);
      expect(html).toContain(`aria-label="第 ${n} 列的原因發生日期"`);
      expect(html).toContain(`aria-label="第 ${n} 列的登記原因"`);
    }
  });

  it('兩個日期是日期輸入，不早於 1900-01-01，登記日期不晚於列印日期', () => {
    expect(html.match(/name="roster-row-0-registered-on"[^>]*type="date"|type="date"[^>]*name="roster-row-0-registered-on"/)).not.toBeNull();
    expect(html).toContain('min="1900-01-01"');
    // 列印日期是 2026-11-20，兩個日期的上限都是它
    const registered = html.match(/<input[^>]*id="roster-row-0-registered-on"[^>]*>/)?.[0] ?? '';
    expect(registered).toContain('max="2026-11-20"');
  });

  it('原因發生日期的上限是已填的登記日期', () => {
    const s = updateRow(withType('common', 2), 0, { registeredOn: '2020-05-01' });
    const cause = render(s).match(/<input[^>]*id="roster-row-0-cause-on"[^>]*>/)?.[0] ?? '';
    expect(cause).toContain('max="2020-05-01"');
  });

  it('列印日期還沒填時，日期的上限是今天', () => {
    const s = setType(initialRosterForm(), 'sole');
    const registered = render(s).match(/<input[^>]*id="roster-row-0-registered-on"[^>]*>/)?.[0] ?? '';
    expect(registered).toContain('max="2026-11-28"');
  });

  it('三項都不是必填：沒有 required，也沒有 aria-required', () => {
    expect(html).not.toContain('required');
    expect(html).not.toContain('aria-required');
  });

  it('登記原因的選單沒選時是空的，選了顯示選項文字', () => {
    const s = updateRow(withType('common', 2), 0, { reason: '繼承' });
    expect(render(s)).toContain('title="繼承"');
  });

  it('沒選「其他」時沒有原因文字欄，選了才出現', () => {
    expect(html).not.toContain(ROSTER_FIELD.reasonOther(0));
    const s = updateRow(withType('common', 2), 0, { reason: '其他' });
    const out = render(s);
    expect(out).toContain(`<label for="${ROSTER_FIELD.reasonOther(0)}">原因文字</label>`);
    expect(out).toContain('maxLength="40"');
    // 第 2 列沒選，仍然沒有文字欄
    expect(out).not.toContain(ROSTER_FIELD.reasonOther(1));
  });

  it('選「其他」而且有文字時，文字欄帶著值', () => {
    const s = updateRow(withType('common', 2), 0, { reason: '其他', reasonOther: '法院和解' });
    expect(render(s)).toContain('value="法院和解"');
  });

  it('固定提示只出現一次，不寫哪一個日期是所有權變動的日期', () => {
    expect(html.match(/所有權資料依平台核對謄本時所記，可能已有變動，以地政機關最新謄本為準。/g)).toHaveLength(1);
    expect(html).not.toMatch(/變動日|取得日|生效日|以登記日期為準|以原因發生日期為準/);
  });

  it('不寫 inline style', () => {
    expect(withoutSelectPlaceholderStyle(html)).not.toContain('style=');
    expect(withoutSelectPlaceholderStyle(render(updateRow(withType('common', 2), 0, { reason: '其他' })))).not.toContain('style=');
  });
});

describe('RosterEditor：申請人那一列的提示', () => {
  const HINT = '建議填寫，之後處理所有權移轉會用到';

  it('單獨所有：三項沒填時顯示提示，並關聯到三個輸入', () => {
    const html = render(withType('sole'));
    expect(html).toContain(HINT);
    expect(html).toContain('id="roster-row-0-registration-hint"');
    for (const field of [ROSTER_FIELD.registeredOn(0), ROSTER_FIELD.causeOn(0), ROSTER_FIELD.reason(0)]) {
      const tag = html.match(new RegExp(`<[a-z]+[^>]*id="${field}"[^>]*>`))?.[0] ?? '';
      expect(tag).toContain('aria-describedby="roster-row-0-registration-hint"');
    }
  });

  it('單獨所有：三項都填了，提示消失', () => {
    const s = updateRow(withType('sole'), 0, { registeredOn: '2020-05-01', causeOn: '2020-04-01', reason: '買賣' });
    expect(render(s)).not.toContain(HINT);
  });

  it('共有：只有申請人那一列顯示提示', () => {
    const s = setApplicant(withType('common', 3), 1);
    const html = render(s);
    expect(html.match(new RegExp(HINT, 'g'))).toHaveLength(1);
    expect(html).toContain('id="roster-row-1-registration-hint"');
    expect(html).not.toContain('id="roster-row-0-registration-hint"');
  });

  it('還沒標申請人：不顯示提示', () => {
    expect(render(withType('common', 2))).not.toContain(HINT);
  });

  it('提示不是錯誤：沒有 aria-invalid，不用錯誤的樣式', () => {
    const html = render(withType('sole'));
    expect(html).not.toContain('aria-invalid');
    expect(html).not.toMatch(/class="[^"]*error[^"]*"[^>]*>建議填寫/);
  });
});

describe('RosterEditor：登記資料的錯誤', () => {
  const base = updateRow(setApplicant(withType('common', 2), 0), 1, { registeredOn: '2026-12-01' });
  const errors = {
    [ROSTER_FIELD.registeredOn(1)]: '登記日期不得晚於列印日期。',
    [ROSTER_FIELD.reason(0)]: '登記原因必須是選單內的一項。',
  };

  it('還沒離開欄位也沒送出：不顯示錯誤', () => {
    const html = render(base, { errors });
    expect(html).not.toContain('登記日期不得晚於列印日期');
    expect(html).not.toContain('aria-invalid');
  });

  it('送出後：錯誤顯示在那一列的登記日期下，輸入標記無效並用 aria-describedby 連到錯誤', () => {
    const html = render(base, { errors, submitted: true });
    expect(html).toContain(`id="${ROSTER_FIELD.registeredOn(1)}-error"`);
    expect(html).toContain('登記日期不得晚於列印日期。');
    const input = html.match(/<input[^>]*id="roster-row-1-registered-on"[^>]*>/)?.[0] ?? '';
    expect(input).toContain('aria-invalid="true"');
    expect(input).toContain(`aria-describedby="${ROSTER_FIELD.registeredOn(1)}-error"`);
    // 第 1 列的登記日期沒有錯，不引用錯誤文字
    expect(html).not.toContain(`${ROSTER_FIELD.registeredOn(0)}-error`);
  });

  it('登記原因的錯誤也連到選單', () => {
    const html = render(base, { errors, submitted: true });
    expect(html).toContain(`id="${ROSTER_FIELD.reason(0)}-error"`);
    expect(html).toContain('登記原因必須是選單內的一項。');
    expect(html).toContain(`aria-describedby="${ROSTER_FIELD.reason(0)}-error`);
  });

  it('伺服器回 400：錯誤一律顯示在對應的列，訊息保留伺服器的文字', () => {
    const html = render(base, { serverError: { field: ROSTER_FIELD.causeOn(1), message: '第 2 列的原因發生日期不得晚於登記日期' } });
    expect(html).toContain(`id="${ROSTER_FIELD.causeOn(1)}-error"`);
    expect(html).toContain('第 2 列的原因發生日期不得晚於登記日期');
    expect(html).not.toContain(`${ROSTER_FIELD.causeOn(0)}-error`);
  });

  it('原因文字的錯誤顯示在文字欄下', () => {
    const s = updateRow(base, 0, { reason: '其他', reasonOther: 'A123456789' });
    const html = render(s, { errors: { [ROSTER_FIELD.reasonOther(0)]: '原因文字不得含證號，也不得超過 40 字。' }, submitted: true });
    expect(html).toContain(`id="${ROSTER_FIELD.reasonOther(0)}-error"`);
    expect(html).toContain('原因文字不得含證號');
  });

  it('有提示又有錯誤時，aria-describedby 兩個都連', () => {
    const s = setApplicant(withType('sole'), 0);
    const html = render(s, { errors: { [ROSTER_FIELD.registeredOn(0)]: '登記日期不得晚於列印日期。' }, submitted: true });
    const input = html.match(/<input[^>]*id="roster-row-0-registered-on"[^>]*>/)?.[0] ?? '';
    expect(input).toContain(`aria-describedby="${ROSTER_FIELD.registeredOn(0)}-error roster-row-0-registration-hint"`);
  });
});
