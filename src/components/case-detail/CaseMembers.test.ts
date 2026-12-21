// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import CaseMembers from './CaseMembers';
import { CORRECT_EMAIL_TEXT, CorrectEmailConfirm } from './CorrectEmailDialog';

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
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe('更正 Email 的入口', () => {
  it('有權限：有效的承租人與共同承租人各有一個，按鈕寫出是哪一位', () => {
    expect(buttons(render({ canCorrectEmail: true }))).toEqual(['更正李承租的 Email', '更正張共同的 Email']);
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
    expect(buttons(render({ canAddCoLessee: true, canCorrectEmail: true }))).toEqual(['加入共同承租人', '更正李承租的 Email', '更正張共同的 Email']);
  });

  it('對話框在按下之前不出現', () => {
    expect(render({ canCorrectEmail: true })).not.toContain('role="dialog"');
  });
});

describe('再次確認的內容', () => {
  const confirm = (props: Partial<Parameters<typeof CorrectEmailConfirm>[0]> = {}) =>
    text(renderToStaticMarkup(createElement(CorrectEmailConfirm, { name: '李承租', current: 'lessee@example.com', next: 'new@example.com', consentLinkAffected: false, ...props })));

  it('寫出舊的與新的 Email，與舊 Email 立刻不能再看這件案件', () => {
    const t = confirm();
    expect(t).toContain(CORRECT_EMAIL_TEXT.current);
    expect(t).toContain('lessee@example.com');
    expect(t).toContain(CORRECT_EMAIL_TEXT.next);
    expect(t).toContain('new@example.com');
    expect(t).toContain('舊 Email 會立刻不能再看這件案件');
  });

  it('轉租案件已送簽：寫明先前的轉租同意確認書連結會立刻失效，並對新的 Email 重新交付', () => {
    const t = confirm({ consentLinkAffected: true });
    expect(t).toContain('先前交給李承租的轉租同意確認書連結會立刻失效');
    expect(t).toContain('重新交付');
  });

  it('不是轉租案件，或轉租契約書還沒送簽：不提轉租同意確認書', () => {
    expect(confirm({ consentLinkAffected: false })).not.toContain('轉租同意確認書');
  });

  it('目前沒有 Email：寫沒有', () => {
    expect(confirm({ current: null })).toContain('沒有');
  });
});
