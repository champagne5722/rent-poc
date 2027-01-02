import { describe, expect, it } from 'vitest';
import { buildRealTodoRows, draftDeadline, type RealTodoFact } from './real-todo';

// 資料庫的事實換成我的待辦的列（#910）。純函式：事實由 load.ts 讀出，這裡只管分組、排序與文字。

const TODAY = '2026-12-18';

const draftCase = (over: Partial<Extract<RealTodoFact, { type: 'case_draft' }>> = {}): RealTodoFact => ({
  type: 'case_draft',
  id: 'C1',
  caseKind: 'management',
  hostOrgName: '安家租賃管理股份有限公司',
  place: '示範大樓 3 樓',
  counterparty: '王先生',
  createdOn: '2026-12-10',
  termStart: null,
  termEnd: null,
  deliveredOn: null,
  ...over,
});

describe('案件草稿', () => {
  it('合約還沒交付：輪到我「準備契約書」，沒有期限，開得到案件', () => {
    const [row] = buildRealTodoRows([draftCase()], TODAY);
    expect(row).toMatchObject({
      caseId: 'C1',
      group: 'myTurn',
      kind: 'case',
      action: '準備租賃住宅委託管理契約書',
      subject: '委託管理案件',
      place: '示範大樓 3 樓',
      waitingFor: null,
      dueDate: null,
      dueText: null,
      basis: null,
    });
    expect(row.facts).toEqual(expect.arrayContaining([{ label: '主辦', value: '安家租賃管理股份有限公司' }, { label: '委託人', value: '王先生' }, { label: '建立日期', value: '2026-12-10' }]));
    expect(row.facts.map((f) => f.label)).not.toContain('期間');
  });

  it('租賃案件的契約名稱是住宅租賃契約書，對方當事人是承租人', () => {
    const [row] = buildRealTodoRows([draftCase({ caseKind: 'lease', counterparty: '林先生' })], TODAY);
    expect(row.action).toBe('準備住宅租賃契約書');
    expect(row.facts).toContainEqual({ label: '承租人', value: '林先生' });
  });

  it('還沒有對方當事人時，不列對方', () => {
    const [row] = buildRealTodoRows([draftCase({ counterparty: null })], TODAY);
    expect(row.facts.map((f) => f.label)).not.toContain('委託人');
  });

  it('有期間時寫期間', () => {
    const [row] = buildRealTodoRows([draftCase({ termStart: '2027-01-01', termEnd: '2027-12-31' })], TODAY);
    expect(row.facts).toContainEqual({ label: '期間', value: '2027-01-01 至 2027-12-31' });
  });

  it('已記錄交付日、審閱期還沒滿：送簽，期限欄是可簽日，寫「N 天後可簽」並附法定依據', () => {
    // 交付日 12-16，可簽日 12-20
    const [row] = buildRealTodoRows([draftCase({ deliveredOn: '2026-12-16' })], TODAY);
    expect(row).toMatchObject({ action: '送簽租賃住宅委託管理契約書', dueLabel: '可簽日', dueDate: '2026-12-20', dueText: '2 天後可簽', group: 'dueSoon' });
    expect(row.basis).toMatchObject({ origin: 'statutory', originLabel: '依法規' });
    expect(row.basis!.legalBasis.length).toBeGreaterThan(0);
    expect(row.facts).toContainEqual({ label: '契約交付日', value: '2026-12-16' });
  });

  it('審閱期已滿：寫「已可簽」，不寫逾期，也不進已逾期', () => {
    const [row] = buildRealTodoRows([draftCase({ deliveredOn: '2026-12-10' })], TODAY);
    expect(row).toMatchObject({ dueLabel: '可簽日', dueDate: '2026-12-14', dueText: '已可簽', group: 'myTurn' });
  });

  it('包租案件不受審閱期閘門管：寫送簽，沒有可簽日、期限與法定依據', () => {
    const [row] = buildRealTodoRows([draftCase({ caseKind: 'master_lease', deliveredOn: '2026-12-16' })], TODAY);
    expect(row).toMatchObject({ action: '送簽住宅包租契約書', dueLabel: '期限', dueDate: null, dueText: null, basis: null, group: 'myTurn' });
  });

  it('可簽日當天算已可簽', () => {
    const [row] = buildRealTodoRows([draftCase({ deliveredOn: '2026-12-14' })], TODAY);
    expect(row.dueText).toBe('已可簽');
  });
});

describe('申請', () => {
  it('收到的申請：輪到我決定是否接受', () => {
    const [row] = buildRealTodoRows([{ type: 'request_inbox', id: 'R1', kindLabel: '委託管理申請', place: '2 個租賃單位', submittedOn: '2026-12-12' }], TODAY);
    expect(row).toMatchObject({ caseId: null, kind: 'request', group: 'myTurn', action: '決定是否接受申請', subject: '委託管理申請', place: '2 個租賃單位', waitingFor: null });
    expect(row.facts).toContainEqual({ label: '送出日期', value: '2026-12-12' });
  });

  it('送出的申請：等收件的業者，寫出是哪一家', () => {
    const [row] = buildRealTodoRows([{ type: 'request_pending', id: 'R2', kindLabel: '住宅包租申請', practiceName: '好室包租股份有限公司', place: '1 個租賃單位', submittedOn: '2026-12-13' }], TODAY);
    expect(row).toMatchObject({ action: '等待受理申請', group: 'waiting', waitingFor: '好室包租股份有限公司', subject: '住宅包租申請' });
    expect(row.facts).toContainEqual({ label: '受理的組織', value: '好室包租股份有限公司' });
  });

  it('業者代辦的申請等屋主確認：等屋主，寫屋主姓名', () => {
    const [row] = buildRealTodoRows([{ type: 'request_waiting_owner', id: 'R3', kindLabel: '委託管理申請', ownerName: '羅先生', createdOn: '2026-12-15' }], TODAY);
    expect(row).toMatchObject({ group: 'waiting', waitingFor: '羅先生', place: '物件尚未登錄' });
  });

  it('屋主收到業者代辦的申請：輪到我確認', () => {
    const [row] = buildRealTodoRows([{ type: 'request_owner_confirm', id: 'R4', kindLabel: '委託管理申請', practiceName: '小日子租賃工作室', createdOn: '2026-12-15' }], TODAY);
    expect(row).toMatchObject({ group: 'myTurn', action: '確認代辦申請', waitingFor: null });
    expect(row.facts).toContainEqual({ label: '送出的組織', value: '小日子租賃工作室' });
  });
});

describe('詢問', () => {
  it('新的詢問：輪到我回覆，寫出詢問人與內容', () => {
    const [row] = buildRealTodoRows([{ type: 'inquiry', id: 'Q1', listingTitle: '近捷運兩房', name: '王小明', message: '想週末看屋', receivedOn: '2026-12-17' }], TODAY);
    expect(row).toMatchObject({ kind: 'inquiry', group: 'myTurn', action: '回覆詢問', subject: '詢問', place: '近捷運兩房' });
    expect(row.facts).toEqual([
      { label: '詢問人', value: '王小明' },
      { label: '內容', value: '想週末看屋' },
      { label: '收到日期', value: '2026-12-17' },
    ]);
  });

  it('沒有留姓名與內容時不列那兩項', () => {
    const [row] = buildRealTodoRows([{ type: 'inquiry', id: 'Q2', listingTitle: '近捷運兩房', name: null, message: null, receivedOn: '2026-12-17' }], TODAY);
    expect(row.facts).toEqual([{ label: '收到日期', value: '2026-12-17' }]);
  });
});

describe('排序與編號', () => {
  it('分組順序固定：有期限的先，輪到我，等別人在最後；同組保持輸入順序', () => {
    const facts: RealTodoFact[] = [
      { type: 'request_pending', id: 'R2', kindLabel: '住宅包租申請', practiceName: 'B', place: 'x', submittedOn: '2026-12-13' },
      { type: 'inquiry', id: 'Q1', listingTitle: 'L', name: null, message: null, receivedOn: '2026-12-17' },
      draftCase({ id: 'C9', deliveredOn: '2026-12-16' }),
      draftCase({ id: 'C8' }),
    ];
    const rows = buildRealTodoRows(facts, TODAY);
    expect(rows.map((r) => [r.group, r.caseId ?? r.id])).toEqual([
      ['dueSoon', 'C9'],
      ['myTurn', expect.stringContaining('inquiry')],
      ['myTurn', 'C8'],
      ['waiting', expect.stringContaining('request')],
    ]);
  });

  it('每一列的編號不重複', () => {
    const facts: RealTodoFact[] = [draftCase({ id: 'C1' }), draftCase({ id: 'C2' }), { type: 'inquiry', id: 'Q1', listingTitle: 'L', name: null, message: null, receivedOn: '2026-12-17' }];
    const ids = buildRealTodoRows(facts, TODAY).map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('沒有事實時回空陣列', () => {
    expect(buildRealTodoRows([], TODAY)).toEqual([]);
  });
});

describe('案件草稿的期限依據（#900）', () => {
  it('審閱期的案件：可簽日、文字與依據和我的待辦那一列相同', () => {
    const fact = draftCase({ caseKind: 'lease', deliveredOn: '2026-12-16' });
    const [row] = buildRealTodoRows([fact], TODAY);
    const deadline = draftDeadline('lease', '2026-12-16', TODAY)!;
    expect(deadline).toMatchObject({ dueLabel: '可簽日', dueDate: '2026-12-20', dueText: '2 天後可簽' });
    expect(deadline.basis).toEqual(row.basis);
    expect(deadline.basis.startPoint).toBe('契約全文交付日；可簽日是交付日加 4 日');
    expect(deadline.basis.legalBasis).toContain('民法第 120 條第 2 項');
  });

  it('還沒交付、包租（不擋送簽）都沒有期限依據', () => {
    expect(draftDeadline('lease', null, TODAY)).toBeNull();
    expect(draftDeadline('master_lease', '2026-12-16', TODAY)).toBeNull();
  });
});

describe('轉租通知出租人待處理（#1086）', () => {
  const notice = (over: Partial<Extract<RealTodoFact, { type: 'sublease_notice' }>> = {}): RealTodoFact => ({
    type: 'sublease_notice',
    id: 'S1',
    reason: 'due_soon',
    place: '示範大樓 5 樓',
    completedOn: '2026-12-01',
    dueOn: '2026-12-31',
    failureReason: null,
    ...over,
  });

  it('期限前 7 日內：期限將到，開得到案件，附法定依據與期限', () => {
    const [row] = buildRealTodoRows([notice({ dueOn: '2026-12-22' })], TODAY);
    expect(row).toMatchObject({ caseId: 'S1', kind: 'case', group: 'dueSoon', action: '通知出租人', subject: '轉租案件', dueLabel: '期限', dueDate: '2026-12-22', dueText: '剩 4 天' });
    expect(row.basis).toMatchObject({ origin: 'statutory' });
    expect(row.basis!.legalBasis.join('')).toContain('第 29 條第 3 項');
  });

  it('三種原因的列都指到案件頁的通知出租人區（錨點）', () => {
    for (const reason of ['due_soon', 'overdue', 'delivery_failed'] as const) {
      const [row] = buildRealTodoRows([notice({ reason })], TODAY);
      expect(row.caseAnchor, reason).toBe('sublease-owner-notice');
    }
  });

  it('已過期限：已逾期，文字寫逾期天數', () => {
    const [row] = buildRealTodoRows([notice({ reason: 'overdue', dueOn: '2026-12-15' })], TODAY);
    expect(row).toMatchObject({ group: 'overdue', action: '通知出租人（已過期限）', dueText: '已逾期 3 天' });
  });

  it('寄送失敗：寫失敗原因，動作是重寄或改以書面通知', () => {
    const [row] = buildRealTodoRows([notice({ reason: 'delivery_failed', failureReason: '收件信箱無法投遞' })], TODAY);
    expect(row.action).toBe('重寄或改以書面通知出租人');
    expect(row.facts).toContainEqual({ label: '寄送失敗原因', value: '收件信箱無法投遞' });
  });
});

describe('等誰（#1242：原本由示範列的測試守住）', () => {
  it('等別人的每一列都寫出等誰；其他分組不寫', () => {
    const facts: RealTodoFact[] = [
      { type: 'request_pending', id: 'R2', kindLabel: '住宅包租申請', practiceName: '好室包租股份有限公司', place: 'x', submittedOn: '2026-12-13' },
      { type: 'request_waiting_owner', id: 'R3', kindLabel: '委託管理申請', ownerName: '羅先生', createdOn: '2026-12-15' },
      { type: 'request_inbox', id: 'R1', kindLabel: '委託管理申請', place: 'x', submittedOn: '2026-12-12' },
      { type: 'inquiry', id: 'Q1', listingTitle: 'L', name: null, message: null, receivedOn: '2026-12-17' },
      draftCase({ id: 'C1' }),
      draftCase({ id: 'C2', deliveredOn: '2026-12-16' }),
    ];
    const rows = buildRealTodoRows(facts, TODAY);
    expect(rows.filter((r) => r.group === 'waiting')).toHaveLength(2);
    for (const row of rows) {
      if (row.group === 'waiting') expect(row.waitingFor, row.id).toBeTruthy();
      else expect(row.waitingFor, row.id).toBeNull();
    }
  });
});

describe('起租前解除的通知沒有到承租人（#1561）', () => {
  const people = [{ name: '王小明', reasonText: '沒有能用的 Email' }, { name: '李小華', reasonText: '收件信箱無法投遞' }];

  it('等同意時：寫要做什麼、是哪幾位、為什麼，與最後一天；開得到案件', () => {
    const [row] = buildRealTodoRows([{ type: 'cancellation_notice', id: 'K1', event: 'proposed', place: '示範大樓 5 樓', expiresOn: '2026-12-25', people }], TODAY);
    expect(row).toMatchObject({ caseId: 'K1', kind: 'case', group: 'myTurn', action: '自行告訴承租人已送出起租前解除', place: '示範大樓 5 樓', basis: null });
    expect(row.facts).toEqual([
      { label: '沒有收到通知的承租人', value: '王小明（沒有能用的 Email）、李小華（收件信箱無法投遞）' },
      { label: '等同意的最後一天', value: '2026-12-25' },
    ]);
  });

  it('完成之後：改成把簽名文件印出來交付，沒有最後一天', () => {
    const [row] = buildRealTodoRows([{ type: 'cancellation_notice', id: 'K1', event: 'agreed', place: '示範大樓 5 樓', expiresOn: null, people }], TODAY);
    expect(row).toMatchObject({ action: '把解除的簽名文件印出來交給承租人' });
    expect(row.facts).toHaveLength(1);
  });
});
