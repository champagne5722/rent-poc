// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import CaseMembers, { CoLesseeFields } from './CaseMembers';
import MemberNameDialog, { MEMBER_NAME_TEXT, MemberNameField, memberLabel } from './MemberNameDialog';
import { CORRECT_EMAIL_TEXT, CorrectEmailConfirm, CorrectEmailField } from './CorrectEmailDialog';
import CertificateSendPanel from '@/components/inspection/CertificateSendPanel';
import { HolderMissingNames } from '@/components/PaymentAccountList';
import { caseMembersHref, FILL_MEMBER_NAME_LABEL } from '@/lib/inspection-certificates/send';

// 案件成員區的「更正 Email」（#1051）：承租人與共同承租人各有入口；沒有權限、已結束的成員、非承租人沒有。
// 送出前再次確認，寫出舊的與新的 Email；轉租案件已送簽時，寫明先前的轉租同意確認書連結會立刻失效。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面；對話框在按下之前不出現，確認內容拆出來單獨檢查。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const members: CaseDetailMember[] = [
  { id: 'M1', relationLabel: '出租人', name: '王出租', email: 'lessor@example.com', joinedOn: '2026-12-01', active: true, tenant: false },
  { id: 'M2', relationLabel: '承租人', name: '李承租', email: 'lessee@example.com', joinedOn: '2026-12-02', active: true, tenant: true },
  { id: 'M3', relationLabel: '共同承租人', name: '張共同', email: 'co@example.com', joinedOn: '2026-12-03', active: true, tenant: true },
  { id: 'M4', relationLabel: '共同承租人', name: '陳舊人', email: 'old@example.com', joinedOn: '2026-12-01', active: false, tenant: true },
];
const render = (props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(CaseMembers, { caseId: 'C1', members, canAddCoLessee: false, ...props }));
// 按鈕的可見文字短，用 aria-label 帶是哪一位；沒有 aria-label 的按鈕用可見文字
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map((m) => m[1].match(/aria-label="([^"]*)"/)?.[1] ?? m[2]);
const visibleTexts = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe('更正 Email 的入口', () => {
  it('有權限：有效的承租人與共同承租人各有一個，按鈕寫出是哪一位', () => {
    expect(buttons(render({ canCorrectEmail: true })).filter((b) => b.startsWith('更正'))).toEqual(['更正李承租的 Email', '更正張共同的 Email']);
  });

  it('按鈕的可見文字是短的「更正 Email」，姓名只在 aria-label：長姓名與長 email 不會被按鈕擠壓', () => {
    const html = render({ canCorrectEmail: true });
    expect(visibleTexts(html).filter((t) => t.includes('更正'))).toEqual(['更正 Email', '更正 Email']);
    expect(html).toContain('aria-label="更正李承租的 Email"');
  });

  it('長姓名與長 email 在窄螢幕能換行，按鈕放在姓名與 email 下方，不佔右側欄', () => {
    const long = { ...members[1], name: '歐陽非常非常長的姓名用來測試換行', email: 'an-extremely-long-address-for-testing-wrapping@very-long-company-name.example.com' };
    const html = render({ members: [long], canCorrectEmail: true });
    expect(html).toMatch(/class="[^"]*break-words[^"]*"[^>]*>歐陽/);
    expect(html).toMatch(/class="[^"]*break-all[^"]*"[^>]*>an-extremely/);
    // 按鈕在中間欄（姓名與 email 同一欄），不在右側 shrink-0 的欄
    const mid = html.slice(html.indexOf('min-w-0 flex-1'), html.indexOf('shrink-0 text-xs'));
    expect(mid).toContain('aria-label="更正歐陽非常非常長的姓名用來測試換行的 Email"');
  });

  it('沒有權限（或案件已結案、已放棄）：沒有入口', () => {
    expect(buttons(render({ canCorrectEmail: false }))).toEqual([]);
    expect(buttons(render())).toEqual([]);
  });

  it('出租人、已結束的成員沒有入口', () => {
    const t = buttons(render({ canCorrectEmail: true }));
    expect(t.join()).not.toContain('王出租');
    expect(t.join()).not.toContain('陳舊人');
  });

  it('別的組織的成員看不到 email，也沒有入口（載入時 canCorrectEmail 是 false）', () => {
    const html = render({ members: [{ ...members[1], email: null }], canCorrectEmail: false });
    expect(html).not.toContain('@');
    expect(buttons(html)).toEqual([]);
  });

  it('能加入共同承租人與能更正 Email 同時存在，互不影響', () => {
    expect(buttons(render({ canAddCoLessee: true, canCorrectEmail: true }))).toEqual([
      '加入共同承租人',
      '修改姓名：李承租',
      '更正李承租的 Email',
      '修改姓名：張共同',
      '更正張共同的 Email',
    ]);
  });

  it('對話框在按下之前不出現', () => {
    expect(render({ canCorrectEmail: true })).not.toContain('role="dialog"');
  });
});

describe('主辦組織自己填的姓名（migration 0611）', () => {
  const blank = { ...members[2], name: '' };

  it('沒有填過姓名：顯示「未填姓名」，按鈕是「填寫姓名」，用 Email 稱呼這位成員', () => {
    const html = render({ members: [blank], canCorrectEmail: true });
    expect(text(html)).toContain(`|${MEMBER_NAME_TEXT.missing}|`);
    expect(buttons(html)).toEqual(['填寫姓名：co@example.com', '更正co@example.com的 Email']);
    expect(visibleTexts(html)).toEqual(['填寫姓名', '更正 Email']);
  });

  it('已經有姓名：按鈕是「修改姓名」', () => {
    expect(buttons(render({ canCorrectEmail: true })).filter((b) => b.includes('姓名'))).toEqual(['修改姓名：李承租', '修改姓名：張共同']);
  });

  it('沒有權限、出租人、已結束的成員：沒有填寫或修改姓名的入口；沒有姓名時仍顯示「未填姓名」', () => {
    const html = render({ members: [blank, { ...members[0] }, { ...members[3], name: '' }] });
    expect(buttons(html)).toEqual([]);
    expect(text(html).split(`|${MEMBER_NAME_TEXT.missing}|`).length - 1).toBe(2);
    expect(buttons(render({ members: [members[0], members[3]], canCorrectEmail: true }))).toEqual([]);
  });

  it('姓名欄位：有 label、name 與 autocomplete；有錯誤時 aria-invalid 與錯誤文字相連', () => {
    const field = (error: string | null) => renderToStaticMarkup(createElement(MemberNameField, { value: '李共同', error, onChange: () => undefined }));
    expect(field(null)).toContain('for="member-name"');
    expect(field(null)).toContain('name="name"');
    expect(field(null)).toContain('autoComplete="section-cotenant name"');
    expect(field(null)).not.toContain('aria-invalid');
    expect(field('儲存失敗，請再試一次')).toContain('aria-invalid="true"');
    expect(field('儲存失敗，請再試一次')).toContain('role="alert"');
  });

  it('對話框在按下之前不出現', () => {
    expect(renderToStaticMarkup(createElement(MemberNameDialog, { caseId: 'C1', member: null, onClose: () => undefined, onDone: () => undefined }))).not.toContain('role="dialog"');
  });

  it('稱呼的順序：姓名、Email、關係', () => {
    expect(memberLabel({ name: '李承租', email: 'a@example.com', relationLabel: '承租人' })).toBe('李承租');
    expect(memberLabel({ name: '', email: 'a@example.com', relationLabel: '承租人' })).toBe('a@example.com');
    expect(memberLabel({ name: '', email: null, relationLabel: '承租人' })).toBe('承租人');
  });
});

describe('再次確認的內容', () => {
  const confirm = (props: Partial<Parameters<typeof CorrectEmailConfirm>[0]> = {}) =>
    text(renderToStaticMarkup(createElement(CorrectEmailConfirm, { current: 'lessee@example.com', next: 'new@example.com', consentNote: null, ...props })));

  it('寫出舊的與新的 email，與舊 email 立刻不能再看這件案件', () => {
    const t = confirm();
    expect(t).toContain(CORRECT_EMAIL_TEXT.current);
    expect(t).toContain('lessee@example.com');
    expect(t).toContain(CORRECT_EMAIL_TEXT.next);
    expect(t).toContain('new@example.com');
    expect(t).toContain('舊 email 會立刻不能再看這件案件');
  });

  it('所有租賃類案件都寫：合約上記載的 email 不會改變，重新送簽前要在合約草稿改成新的 email', () => {
    const t = confirm();
    expect(t).toContain('合約上記載的 email 不會改變');
    expect(t).toContain('重新送簽前要在合約草稿改成新的 email');
  });

  it('轉租案件的說明：交付區的說明寫在確認內容裡', () => {
    expect(confirm({ consentNote: '先前交給李承租的轉租同意確認書連結會立刻失效，系統會對新的 email 重新交付。' })).toContain('先前交給李承租的轉租同意確認書連結會立刻失效');
  });

  it('沒有說明（不是轉租案件，或還沒送簽）：不提轉租同意確認書', () => {
    expect(confirm({ consentNote: null })).not.toContain('轉租同意確認書');
  });

  it('目前沒有 email：寫沒有', () => {
    expect(confirm({ current: null })).toContain('沒有');
  });

  it('長 email 能換行', () => {
    const html = renderToStaticMarkup(createElement(CorrectEmailConfirm, { current: 'a-very-long-address-for-the-tenant@example-company-name.example.com', next: 'n@example.com', consentNote: null }));
    expect(html).toMatch(/class="[^"]*break-all[^"]*"[^>]*>a-very-long/);
  });
});

describe('新的 email 欄位', () => {
  const field = (props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(CorrectEmailField, { value: '', error: null, onChange: () => undefined, ...props }));

  it('有 name、label、type 與 autocomplete', () => {
    const html = field();
    expect(html).toMatch(/<input[^>]*name="email"/);
    expect(html).toMatch(/<input[^>]*type="email"/);
    expect(html).toContain('for="correct-email"');
    expect(html).toMatch(/autoComplete="section-cotenant email"|autocomplete="section-cotenant email"/);
  });

  it('有錯誤：aria-invalid 與錯誤文字相連；沒有錯誤：沒有 aria-invalid', () => {
    const bad = field({ error: '新的 email 與目前相同' });
    expect(bad).toContain('aria-invalid="true"');
    expect(bad).toMatch(/aria-describedby="correct-email-error"/);
    expect(bad).toMatch(/role="alert"[^>]*>新的 email 與目前相同/);
    expect(field()).not.toContain('aria-invalid');
  });
});

describe('姓名會出現在哪裡、缺姓名時從哪裡走過來（#1783）', () => {
  it('填寫姓名的對話框寫明：會印在點交證明上，簽的人都看得到', () => {
    expect(MEMBER_NAME_TEXT.description).toContain('會印在點交證明上，簽的人都看得到');
    const html = renderToStaticMarkup(createElement(MemberNameField, { value: '', error: null, onChange: () => undefined }));
    expect(html).toContain('姓名');
  });

  it('案件成員區有固定的錨點：送簽被擋與持有人選單的「到案件成員填寫姓名」連到這裡', () => {
    expect(render({ canCorrectEmail: true })).toMatch(/<section id="case-members"/);
    expect(caseMembersHref('C1')).toBe('/cases/C1#case-members');
  });

  it('送簽被擋的原因帶著處理的地方時，畫面顯示成連結', () => {
    const html = renderToStaticMarkup(
      createElement(CertificateSendPanel, {
        contractType: 'sublease',
        options: { status: 'loading' },
        assignments: [],
        onAssignmentsChange: () => undefined,
        onRecheck: () => undefined,
        check: { status: 'blocked', reasons: [{ code: 'lessee_name_missing', message: '有承租人或共同承租人還沒有填姓名', action: { label: FILL_MEMBER_NAME_LABEL, href: caseMembersHref('C1') } }] },
      }),
    );
    expect(html).toMatch(/<a[^>]*href="\/cases\/C1#case-members"[^>]*>到案件成員填寫姓名<\/a>/);
  });

  it('收款帳戶持有人的選單：有人因為沒有姓名而不在選單時，列出要去補填的案件與連結', () => {
    const html = renderToStaticMarkup(createElement(HolderMissingNames, { cases: [{ caseId: 'C1', title: '信義路三段 3 樓', count: 2, href: caseMembersHref('C1') }] }));
    expect(text(html)).toContain('還沒填姓名的承租人與共同承租人不在選單內');
    expect(html).toMatch(/<a[^>]*href="\/cases\/C1#case-members"[^>]*>信義路三段 3 樓（2 位）<\/a>/);
    expect(renderToStaticMarkup(createElement(HolderMissingNames, { cases: [] }))).toBe('');
  });
});

describe('第一次填姓名的表單就要寫明會印在點交證明上（#1783）', () => {
  it('加入共同承租人與補填姓名用同一份告知，寫明簽的人都看得到', () => {
    const html = renderToStaticMarkup(createElement(CoLesseeFields, { name: '', email: '', error: null, onName: () => undefined, onEmail: () => undefined }));
    expect(html).toContain(MEMBER_NAME_TEXT.description);
    expect(MEMBER_NAME_TEXT.description).toContain('會印在點交證明上，簽的人都看得到');
    // 告知和姓名欄位連在一起：輔助科技讀到欄位時會一起讀出來，而且在欄位之前出現
    const id = html.match(/<input[^>]*id="co-lessee-name"[^>]*aria-describedby="([^"]+)"/)?.[1] ?? '';
    expect(id).not.toBe('');
    expect(html.indexOf(`id="${id.split(' ')[0]}"`)).toBeLessThan(html.indexOf('id="co-lessee-email"'));
  });
});
