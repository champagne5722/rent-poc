// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import { demoTodoRows } from '@/lib/demo-seed/mock-data/my-todo-rows';
import { buildRealTodoRows } from '@/lib/my-todo/real-todo';
import type { MyTodoRow } from '@/lib/my-todo/row';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import MyTodo from './MyTodo';
import MyTodoPeek from './MyTodoPeek';

// 我的待辦的畫面（#871）。列的內容在 my-todo-rows.test.ts，這裡檢查畫面有沒有把它們寫出來。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const page = (email: AccountEmail) => renderToStaticMarkup(createElement(MyTodo, { rows: demoTodoRows(email, TODAY) }));
const peek = (row: MyTodoRow) => text(renderToStaticMarkup(createElement(MyTodoPeek, { row })));
const find = (email: AccountEmail, action: string) => demoTodoRows(email, TODAY).find((r) => r.action === action)!;

describe('我的待辦：轉租通知的連結', () => {
  it('轉租通知待處理的列直接連到案件頁的通知出租人區（帶錨點），其他案件待辦不帶', () => {
    const rows = buildRealTodoRows(
      [
        { type: 'sublease_notice', id: 'S1', reason: 'overdue', place: '示範大樓', completedOn: '2026-11-01', dueOn: '2026-12-01', failureReason: null },
        { type: 'case_draft', id: 'C1', caseKind: 'lease', hostOrgName: '示範業者', place: '示範大樓', counterparty: null, createdOn: '2026-12-10', termStart: null, termEnd: null, deliveredOn: null },
      ],
      TODAY,
    );
    const html = renderToStaticMarkup(createElement(MyTodo, { rows }));
    const links = [...html.matchAll(/href="(\/cases\/[^"]*)"/g)].map((m) => m[1]).sort();
    expect(links).toEqual(['/cases/C1', '/cases/S1#sublease-owner-notice']);
  });
});

describe('我的待辦', () => {
  it('標題是選單名稱；示範站的頁首沒有示範資料標示與帳號切換，和正式站相同（#981）', () => {
    const html = page('a.pm1@example.com');
    expect(html).toContain('>我的待辦</h1>');
    expect(html).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).toContain('送簽後的待辦尚未接上');
  });

  it('分組順序是已逾期、期限將到、輪到我、等別人', () => {
    const t = text(page('a.pm1@example.com'));
    const at = ['已逾期', '期限將到', '輪到我', '等別人'].map((label) => t.indexOf(`|${label}|`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('等別人的列寫出等誰；可簽日寫「可簽」；逾期寫天數', () => {
    expect(text(page('d.pm@example.com'))).toContain('|等許志偉|');
    const t = text(page('a.pm1@example.com'));
    expect(t).toContain('|3 天後可簽|');
    expect(t).toContain('|逾期 7 天|');
  });

  it('案件的待辦一次點擊就開到案件詳情，連結不帶 ?account=；申請與詢問仍開摘要（#874，T1 與 T7 的點擊上限是 1）', () => {
    const email = 'a.pm1@example.com';
    const rows = demoTodoRows(email, TODAY);
    const html = page(email);
    const links = [...html.matchAll(/<a[^>]*href="(\/cases\/[^"]+)"/g)].map((m) => m[1].replaceAll('&amp;', '&'));
    const caseRows = rows.filter((r) => r.caseId !== null);
    expect(caseRows.length).toBeGreaterThan(0);
    expect(links.sort()).toEqual(caseRows.map((r) => `/cases/${r.caseId}`).sort());
    // 不是案件的待辦沒有 caseId，點了開摘要（按鈕）
    const others = rows.filter((r) => r.caseId === null);
    expect(others.length).toBeGreaterThan(0);
    expect(html.match(/data-list-row[^>]*><button type="button"/g)).toHaveLength(others.length);
  });

  it('沒有待辦的帳號看到空狀態的說明', () => {
    expect(page('accountant@example.com')).toContain('目前沒有待辦。');
  });

  it('不用 antd', () => {
    for (const file of ['MyTodo.tsx', 'MyTodoPeek.tsx']) expect(readRepoFile(`src/components/my-todo/${file}`)).not.toMatch(/from '(antd|@ant-design)/);
  });
});

describe('讀資料庫的我的待辦（#910）', () => {
  const live = (rows: MyTodoRow[]) => renderToStaticMarkup(createElement(MyTodo, { rows }));
  const rows = buildRealTodoRows(
    [
      { type: 'case_draft', id: '01JABCDEFGHJKMNPQRSTVWXYZ0', caseKind: 'management', hostOrgName: '安家租賃管理股份有限公司', place: '示範大樓 3 樓', counterparty: null, createdOn: '2026-12-10', termStart: null, termEnd: null, deliveredOn: null },
      { type: 'inquiry', id: 'Q1', listingTitle: '近捷運兩房', name: null, message: null, receivedOn: '2026-12-17' },
    ],
    TODAY,
  );

  it('不標示範資料，沒有切換示範帳號；標明送簽後的待辦還沒接上', () => {
    const html = live(rows);
    expect(html).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).toContain('送簽後的待辦尚未接上');
  });

  it('案件的待辦開到現行的案件詳情（不帶示範帳號），詢問開摘要', () => {
    const html = live(rows);
    const links = [...html.matchAll(/<a[^>]*href="(\/cases\/[^"]+)"/g)].map((m) => m[1]);
    expect(links).toEqual(['/cases/01JABCDEFGHJKMNPQRSTVWXYZ0']);
    expect(html.match(/data-list-row[^>]*><button type="button"/g)).toHaveLength(1);
  });

  it('沒有待辦時顯示空狀態的說明', () => {
    expect(live([])).toContain('目前沒有待辦。');
  });
});

describe('右側摘要', () => {
  it('依法規的期限附條文', () => {
    const t = peek(find('a.pm1@example.com', '交付代收的租金給委託人'));
    expect(t).toContain('|依法規|');
    expect(t).toContain('委託管理定型化契約公告第 9 點第 1 項第 7 款');
  });

  it('組織預設的期限寫理由，不出現條文與「法定」', () => {
    const t = peek(find('a.pm1@example.com', '處理未入帳的租金'));
    expect(t).toContain('|組織預設|');
    expect(t).not.toContain('|條文|');
    expect(t).not.toContain('法定');
  });

  it('送簽的待辦寫可簽日，不寫期限', () => {
    const t = peek(find('a.pm1@example.com', '送簽租賃住宅委託管理契約書'));
    expect(t).toContain('|可簽日|');
    expect(t).not.toContain('|期限|');
    expect(t).toContain('2026-12-20，3 天後可簽');
  });

  it('沒有期限規則的待辦不顯示依據', () => {
    expect(peek(find('lin@example.com', '回覆詢問'))).not.toContain('期限的依據');
  });
});
