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
    expect(html).not.toContain('style=');
  });
});
