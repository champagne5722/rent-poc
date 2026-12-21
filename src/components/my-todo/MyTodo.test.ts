// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getRule, type RuleKey } from '@/lib/my-todo/deadline-rules';
import { buildRealTodoRows } from '@/lib/my-todo/real-todo';
import type { MyTodoBasis, MyTodoRow } from '@/lib/my-todo/row';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import MyTodo from './MyTodo';
import MyTodoPeek from './MyTodoPeek';

// 我的待辦的畫面（#871）。列怎麼產生在 lib/my-todo/real-todo.test.ts，這裡檢查畫面有沒有把列寫出來。
// 畫面的輸入是手寫的列（#1242）：四個分組、依法規與組織預設的期限、案件與非案件的待辦各有一列。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

function basisOf(key: RuleKey): MyTodoBasis {
  const rule = getRule(key);
  return {
    label: rule.label,
    origin: rule.origin,
    originLabel: rule.originLabel,
    legalBasis: rule.origin === 'statutory' ? rule.legalBasis : [],
    startPoint: rule.startPoint,
    note: (rule.origin === 'org-default' ? rule.rationale : rule.note) ?? null,
  };
}

const todoRow = (over: Partial<MyTodoRow> & Pick<MyTodoRow, 'id' | 'group' | 'action'>): MyTodoRow => ({
  caseId: null,
  kind: 'case',
  subject: '租賃案件',
  place: '臺北市大安區和平東路二段（範例）18 號 5 樓',
  waitingFor: null,
  dueLabel: '期限',
  dueDate: null,
  dueText: null,
  basis: null,
  facts: [{ label: '主辦', value: '範例租賃管理公司' }],
  ...over,
});

const SAMPLE_ROWS: MyTodoRow[] = [
  todoRow({ id: 'r1', caseId: 'C-RENT', group: 'overdue', action: '處理未入帳的租金', dueDate: '2026-12-10', dueText: '逾期 7 天', basis: basisOf('rent-grace') }),
  todoRow({ id: 'r2', caseId: 'C-RENT', group: 'overdue', action: '交付代收的租金給委託人', subject: '委託管理案件', dueDate: '2026-12-15', dueText: '逾期 2 天', basis: basisOf('collected-funds-handover') }),
  todoRow({ id: 'r3', caseId: 'C-MGMT', group: 'dueSoon', action: '送簽租賃住宅委託管理契約書', subject: '委託管理案件', dueLabel: '可簽日', dueDate: '2026-12-20', dueText: '3 天後可簽', basis: basisOf('review-period') }),
  todoRow({ id: 'r4', group: 'myTurn', kind: 'request', action: '決定是否接受申請', subject: '委託管理申請' }),
  todoRow({ id: 'r5', group: 'myTurn', kind: 'inquiry', action: '回覆詢問', subject: '詢問' }),
  todoRow({ id: 'r6', caseId: 'C-WAIT', group: 'waiting', action: '簽署住宅租賃契約書', waitingFor: '許志偉' }),
];

const page = (rows: MyTodoRow[] = SAMPLE_ROWS) => renderToStaticMarkup(createElement(MyTodo, { rows }));
const peek = (row: MyTodoRow) => text(renderToStaticMarkup(createElement(MyTodoPeek, { row })));
const find = (action: string) => SAMPLE_ROWS.find((r) => r.action === action)!;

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
    const html = page();
    expect(html).toContain('>我的待辦</h1>');
    expect(html).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).toContain('送簽後的待辦尚未接上');
  });

  it('分組順序是已逾期、期限將到、輪到我、等別人', () => {
    const t = text(page());
    const at = ['已逾期', '期限將到', '輪到我', '等別人'].map((label) => t.indexOf(`|${label}|`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('等別人的列寫出等誰；可簽日寫「可簽」；逾期寫天數', () => {
    const t = text(page());
    expect(t).toContain('|等許志偉|');
    expect(t).toContain('|3 天後可簽|');
    expect(t).toContain('|逾期 7 天|');
  });

  it('案件的待辦一次點擊就開到案件詳情，連結不帶 ?account=；申請與詢問仍開摘要（#874，T1 與 T7 的點擊上限是 1）', () => {
    const html = page();
    const links = [...html.matchAll(/<a[^>]*href="(\/cases\/[^"]+)"/g)].map((m) => m[1].replaceAll('&amp;', '&'));
    const caseRows = SAMPLE_ROWS.filter((r) => r.caseId !== null);
    expect(caseRows.length).toBeGreaterThan(0);
    expect(links.sort()).toEqual(caseRows.map((r) => `/cases/${r.caseId}`).sort());
    // 不是案件的待辦沒有 caseId，點了開摘要（按鈕）
    const others = SAMPLE_ROWS.filter((r) => r.caseId === null);
    expect(others.length).toBeGreaterThan(0);
    expect(html.match(/data-list-row[^>]*><button type="button"/g)).toHaveLength(others.length);
  });

  it('沒有待辦時看到空狀態的說明', () => {
    expect(page([])).toContain('目前沒有待辦。');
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
    const t = peek(find('交付代收的租金給委託人'));
    expect(t).toContain('|依法規|');
    expect(t).toContain('委託管理定型化契約公告第 9 點第 1 項第 7 款');
  });

  it('組織預設的期限寫理由，不出現條文與「法定」', () => {
    const t = peek(find('處理未入帳的租金'));
    expect(t).toContain('|組織預設|');
    expect(t).not.toContain('|條文|');
    expect(t).not.toContain('法定');
  });

  it('送簽的待辦寫可簽日，不寫期限', () => {
    const t = peek(find('送簽租賃住宅委託管理契約書'));
    expect(t).toContain('|可簽日|');
    expect(t).not.toContain('|期限|');
    expect(t).toContain('2026-12-20，3 天後可簽');
  });

  it('沒有期限規則的待辦不顯示依據', () => {
    expect(peek(find('回覆詢問'))).not.toContain('期限的依據');
  });
});
