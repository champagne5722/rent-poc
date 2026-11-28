// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialContactForm, validateContactState, type ContactErrors, type ContactFormState } from '@/lib/ownership/conflict-form';
import { CONTACT_FAILURE_ID, CONTACT_FIELD_IDS, ContactFields } from './ConflictContactForm';

// 新增聯絡紀錄的表單（MIL-225 畫面段二）：label、aria-describedby、錯誤用文字顯示、送出失敗時表單不清空。

function render(state: ContactFormState = initialContactForm, errors: ContactErrors = {}, extra: { failure?: string | null; busy?: boolean } = {}): string {
  return renderToStaticMarkup(
    createElement(ContactFields, { state, errors, failure: extra.failure ?? null, busy: extra.busy ?? false, onChange: () => undefined, onSubmit: () => undefined }),
  );
}

describe('聯絡表單：欄位', () => {
  const html = render();

  it('四個輸入都有 label，輸入有 id 與 name', () => {
    for (const [field, id] of Object.entries(CONTACT_FIELD_IDS)) {
      expect(html, field).toContain(`id="${id}"`);
    }
    expect(html).toContain('for="contact-outcome"');
    expect(html).toContain('for="contact-time"');
    expect(html).toContain('<legend');
    expect(html).toContain('聯絡的對象');
    expect(html).toContain('聯絡的管道');
  });

  it('對象有兩個選項，管道有三個選項', () => {
    expect(html.match(/type="radio"/g)).toHaveLength(5);
    for (const text of ['先前的一方', '後來的一方', '電話', 'email', '其他']) expect(html).toContain(text);
  });

  it('時間欄位用 datetime-local，說明不填就用現在', () => {
    expect(html).toContain('type="datetime-local"');
    expect(html).toContain('不填就用現在');
  });
});

describe('聯絡表單：錯誤', () => {
  it('沒填就按送出時，三個必填欄位各顯示一則錯誤，並關聯到輸入', () => {
    const errors = validateContactState(initialContactForm, new Date('2026-11-29T04:00:00Z'));
    const html = render(initialContactForm, errors);
    for (const text of ['請選擇聯絡的對象', '請選擇聯絡的管道', '請填聯絡的結果']) expect(html).toContain(text);
    expect(html).toContain('id="contact-outcome-error"');
    expect(html).toMatch(/<textarea[^>]*aria-describedby="contact-outcome-error"/);
    expect(html).toMatch(/<fieldset id="contact-target"[^>]*aria-describedby="contact-target-error"/);
  });

  it('送出失敗時顯示說明，表單內容保留，按鈕引用說明', () => {
    const html = render({ target: 'later', channel: 'email', outcome: '我寫的結果', contactedAt: '' }, {}, { failure: '網路發生問題。請檢查連線後再送出一次。' });
    expect(html).toContain('網路發生問題');
    expect(html).toContain('我寫的結果');
    expect(html).toContain(`id="${CONTACT_FAILURE_ID}"`);
    expect(html).toContain(`aria-describedby="${CONTACT_FAILURE_ID}"`);
  });
});
