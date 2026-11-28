// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { OPEN_REASONS } from '@/lib/ownership/conflict-decision';
import { CONFLICT_OPEN_REASON_MESSAGES, OWNERSHIP_ROSTER_NOTICE } from '@/lib/ownership/messages';
import ConflictCase from './ConflictCase';
import { ITEM_ID, conflictView, draftRoster } from './test-fixtures';

// 審核台的矛盾個案區塊（MIL-225 畫面段二）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。
// 互動（選決定、焦點移動、確認視窗）的規則在 conflict-form.test.ts、conflict-api.test.ts，畫面的欄位關聯在 ConflictDecision.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => `/desk/ownership/${ITEM_ID}`,
}));

const later = { submittedAt: '2026-11-26T01:00:00.000Z', acquiredAt: '2026-11-25T00:00:00.000Z', fileName: 'chen.pdf', fileUrl: `/api/desk/ownership/${ITEM_ID}/file` };

function render(over: Parameters<typeof conflictView>[0] = {}, draft = draftRoster as typeof draftRoster | null): string {
  return renderToStaticMarkup(
    createElement(AntApp, null, createElement(ConflictCase, { itemId: ITEM_ID, conflict: conflictView(over), laterSubmission: later, draft })),
  );
}

describe('個案區塊：開啟原因', () => {
  it('六個原因各顯示自己的一句說明，不顯示其他五句', () => {
    for (const reason of OPEN_REASONS) {
      const html = render({ openReason: reason });
      expect(html).toContain(CONFLICT_OPEN_REASON_MESSAGES[reason]);
      for (const other of OPEN_REASONS.filter((r) => r !== reason)) expect(html).not.toContain(CONFLICT_OPEN_REASON_MESSAGES[other]);
      expect(html).not.toContain('未記錄');
    }
  });

  it('舊個案的原因是空值，顯示「未記錄」', () => {
    const html = render({ openReason: null });
    expect(html).toContain('開個案的原因');
    expect(html).toContain('未記錄');
  });

  it('顯示先前一方還有幾個有效的登錄，其中幾個沒有對應', () => {
    expect(render({ earlierLiveCount: 3, unlinkedLiveCount: 2 })).toContain('先前的一方還有 3 個有效的登錄，其中 2 個在所有權部上沒有對應。');
  });
});

describe('個案區塊：雙方並列', () => {
  const html = render();

  it('先前的一方與後來的一方各一欄，有組織名稱、遮罩的登記名義人與時間', () => {
    expect(html).toContain('先前的一方');
    expect(html).toContain('後來的一方');
    expect(html).toContain('王家');
    expect(html).toContain('陳家');
    expect(html).toContain('王○明');
    expect(html).toContain('陳○生');
    expect(html).toContain('通過核對時間');
    expect(html).toContain('送件時間');
    expect(html).toContain('2026/11/20 10:00');
    expect(html).toContain('2026/11/26 09:00');
  });

  it('兩欄各有謄本檔的連結，沿用現有的讀檔路徑', () => {
    expect(html).toContain(`href="/api/desk/ownership/${ITEM_ID}/conflict/file"`);
    expect(html).toContain(`href="/api/desk/ownership/${ITEM_ID}/file"`);
    expect(html).toContain('chen.pdf');
  });

  it('沒有謄本檔時不畫連結', () => {
    const none = render({ earlier: { ...conflictView().earlier, submissionId: null } });
    expect(none).not.toContain('/conflict/file');
    expect(none).toContain('沒有謄本檔');
  });

  it('不出現任何組織或節點的 ID', () => {
    for (const id of ['ORG-LATER', 'ORG-EARLIER', 'N-LATER', 'N-EARLIER', 'S-LATER', 'S-EARLIER']) expect(html).not.toContain(id);
  });
});

describe('個案區塊：所有權部比對', () => {
  const html = render();

  it('既有的每一列標對應狀態，用文字，三種都出現', () => {
    expect(html).toContain('有活的對應');
    expect(html).toContain('對應已失效');
    expect(html).toContain('沒有對應');
  });

  it('兩邊不同的列用文字標出，相同的列不標', () => {
    expect(html).toContain('有活的對應');
    expect(html).toContain('對應已失效，與草稿不同');
    expect(html).toContain('沒有對應，與草稿不同');
    expect(html).toContain('申請人，與既有不同');
    expect(html).toContain('與既有不同');
    expect(html).not.toContain('有活的對應，與草稿不同');
    expect(html).toContain('兩份所有權部有 2 列不同。');
  });

  it('兩份表格各有說明文字，列標題有 scope', () => {
    expect(html).toContain('<caption>平台已記錄的所有權部各列</caption>');
    expect(html).toContain('<caption>後來的一方的草稿各列</caption>');
    expect(html).toContain('scope="row"');
  });

  it('固定提示在整個區塊只出現一次', () => {
    expect(html.split(OWNERSHIP_ROSTER_NOTICE)).toHaveLength(2);
  });

  it('沒有既有的所有權部或沒有草稿時，各寫一句說明，不出現 undefined 或 null', () => {
    const noExisting = render({ existingRoster: null });
    expect(noExisting).toContain('平台沒有可顯示的既有所有權部');
    const noDraft = render({}, null);
    expect(noDraft).toContain('這個個案沒有暫存的草稿');
    for (const h of [noExisting, noDraft]) {
      expect(h).not.toContain('undefined');
      expect(h).not.toContain('>null<');
    }
  });

  it('內容相同時說明兩份相同，沒有「不同」的標示', () => {
    const same = render({ existingRoster: { printedOn: '2026-11-20', ownershipType: 'common', rows: conflictView().existingRoster!.rows.slice(0, 1) } }, { ...draftRoster, rows: draftRoster.rows.slice(0, 1) });
    expect(same).toContain('兩份所有權部的內容相同。');
    expect(same).not.toContain('與草稿不同');
  });
});

describe('個案區塊：聯絡紀錄', () => {
  const contacts = [
    { id: 'C1', target: 'earlier' as const, channel: 'phone' as const, outcome: '已電話聯絡，對方同意補件', contactedAt: '2026-11-27T02:00:00.000Z', recordedBy: '營運者甲', recordedAt: '2026-11-27T02:05:00.000Z' },
    { id: 'C2', target: 'later' as const, channel: 'email' as const, outcome: '已寄信', contactedAt: '2026-11-27T03:00:00.000Z', recordedBy: '營運者乙', recordedAt: '2026-11-27T03:05:00.000Z' },
  ];

  it('列表有對象、管道、結果、聯絡時間與記錄的人', () => {
    const html = render({ contacts });
    for (const text of ['對象', '管道', '結果', '聯絡時間', '記錄的人', '先前的一方', '後來的一方', '電話', 'email', '已電話聯絡，對方同意補件', '營運者甲', '營運者乙', '2026/11/27 10:00']) {
      expect(html).toContain(text);
    }
  });

  it('沒有紀錄時顯示空狀態文字', () => {
    expect(render()).toContain('還沒有聯絡紀錄。');
  });

  it('新增的表單每個輸入都有 label，欄位有 name', () => {
    const html = render();
    for (const label of ['聯絡的對象', '聯絡的管道', '聯絡的結果', '聯絡時間']) expect(html).toContain(label);
    expect(html).toContain('for="contact-outcome"');
    expect(html).toContain('for="contact-time"');
    expect(html).toContain('name="contact-outcome"');
    expect(html).toContain('name="contact-time"');
    expect(html).toContain('記下這次聯絡');
  });
});

describe('個案區塊：決定', () => {
  it('個案還開著時顯示三種決定與送出按鈕，不顯示判定表單的送出判定', () => {
    const html = render();
    expect(html).toContain('後來的成立');
    expect(html).toContain('後來的不成立');
    expect(html).toContain('加入為共有人');
    expect(html).toContain('送出決定');
    expect(html).not.toContain('送出判定');
  });
});

describe('個案區塊：已決定', () => {
  const decided = {
    status: 'decided' as const,
    decision: 'later_prevails' as const,
    decisionBasis: null,
    decisionReason: '申請人的謄本較新',
    affectedCaseCount: 4,
    decidedBy: '營運者甲',
    decidedAt: '2026-11-28T04:00:00.000Z',
  };

  it('唯讀顯示決定、理由、決定的人與時間、影響的案件數', () => {
    const html = render(decided);
    expect(html).toContain('個案的決定');
    expect(html).toContain('後來的成立');
    expect(html).toContain('申請人的謄本較新');
    expect(html).toContain('營運者甲');
    expect(html).toContain('2026/11/28 12:00');
    expect(html).toContain('4 個進行中的案件');
  });

  it('沒有輸入框、沒有決定表單、沒有所有權部比對', () => {
    const html = render(decided);
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('送出決定');
    expect(html).not.toContain('所有權部比對');
    expect(html).not.toContain('開個案的原因');
    expect(html).not.toContain('記下這次聯絡');
  });

  it('後來的不成立顯示不符的項目，不顯示影響的案件數', () => {
    const html = render({ ...decided, decision: 'later_rejected', decisionBasis: 'holder_mismatch', affectedCaseCount: 0 });
    expect(html).toContain('後來的不成立');
    expect(html).toContain('登記名義人不符');
    expect(html).not.toContain('影響的案件數');
  });

  it('加入為共有人不顯示影響的案件數', () => {
    expect(render({ ...decided, decision: 'coexist', affectedCaseCount: 0 })).not.toContain('影響的案件數');
  });

  it('已決定的個案仍然顯示聯絡紀錄列表，唯讀', () => {
    const html = render({ ...decided, contacts: [{ id: 'C1', target: 'earlier', channel: 'other', outcome: '當面說明', contactedAt: '2026-11-27T02:00:00.000Z', recordedBy: '甲', recordedAt: '2026-11-27T02:00:00.000Z' }] });
    expect(html).toContain('當面說明');
  });
});
