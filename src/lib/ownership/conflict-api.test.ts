import { describe, expect, it } from 'vitest';
import { CONFLICT_BLOCK_EXPLANATIONS } from './messages';
import {
  CONFLICT_NETWORK_ERROR_MESSAGE,
  blockExplanation,
  classifyDecisionFailure,
  decidedReport,
  fetchConflictPreview,
  parseConflictPreview,
  previewBlockText,
  sendConflictDecision,
  sendContact,
} from './conflict-api';

// 審核台個案畫面呼叫 API 的流程（MIL-225 畫面段二）。fetcher 是注入的假函式。

interface Call {
  url: string;
  body: unknown;
}
function fakeFetch(status: number, json: unknown, calls: Call[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}
const throwingFetch = (async () => {
  throw new Error('offline');
}) as unknown as typeof fetch;

const previewJson = (patch: Record<string, unknown> = {}) => ({
  data: {
    decision: 'later_prevails',
    status: 'open',
    allowed: true,
    block_code: null,
    branch: 'change',
    needs_confirmation: true,
    lapsing_org_count: 2,
    active_case_count: 5,
    ...patch,
  },
});

describe('三種不能做的說明文字', () => {
  it('draft_older_than_roster、coexist_roster_mismatch、conflict_needs_reopen 各有固定說明', () => {
    expect(blockExplanation('draft_older_than_roster')).toBe('這份謄本的列印日期沒有比平台已記錄的新，只能判定不成立。');
    expect(blockExplanation('coexist_roster_mismatch')).toBe('這份謄本的內容與平台已記錄的所有權部不同，或申請人的那一列已有人，不能加入為共有人。');
    expect(blockExplanation('conflict_needs_reopen')).toBe('個案開啟後情況已改變。請判定不成立，並請申請人重新送件。');
  });

  it('沒帶確認的說明也在表裡，說明文字都不為空', () => {
    for (const text of Object.values(CONFLICT_BLOCK_EXPLANATIONS)) expect(text.length).toBeGreaterThan(0);
    expect(blockExplanation('ownership_change_unconfirmed')).toContain('確認');
  });
});

describe('預覽', () => {
  it('讀 snake_case 的回應，數字缺少或不是整數時當成 0', () => {
    expect(parseConflictPreview(previewJson())).toEqual({
      decision: 'later_prevails',
      status: 'open',
      allowed: true,
      blockCode: null,
      branch: 'change',
      needsConfirmation: true,
      lapsingOrgCount: 2,
      activeCaseCount: 5,
    });
    const odd = parseConflictPreview(previewJson({ lapsing_org_count: -1, active_case_count: '5' }));
    expect(odd?.lapsingOrgCount).toBe(0);
    expect(odd?.activeCaseCount).toBe(0);
  });

  it('決定或狀態無法辨識時回 null，不認識的錯誤碼當成沒有', () => {
    expect(parseConflictPreview(previewJson({ decision: 'other' }))).toBeNull();
    expect(parseConflictPreview(previewJson({ status: 'x' }))).toBeNull();
    expect(parseConflictPreview(previewJson({ allowed: 'yes' }))).toBeNull();
    expect(parseConflictPreview({})).toBeNull();
    expect(parseConflictPreview(previewJson({ allowed: false, block_code: 'unknown' }))?.blockCode).toBeNull();
  });

  it('不能做時顯示錯誤碼對應的說明，能做時沒有說明', () => {
    for (const code of ['draft_older_than_roster', 'coexist_roster_mismatch', 'conflict_needs_reopen'] as const) {
      const p = parseConflictPreview(previewJson({ allowed: false, block_code: code }));
      expect(p && previewBlockText(p)).toBe(blockExplanation(code));
    }
    expect(previewBlockText(parseConflictPreview(previewJson())!)).toBeNull();
  });

  it('不能做卻沒有錯誤碼時，用要求重新送件的說法；個案已決定時顯示已決定', () => {
    const noCode = parseConflictPreview(previewJson({ allowed: false }))!;
    expect(previewBlockText(noCode)).toBe(blockExplanation('conflict_needs_reopen'));
    const decided = parseConflictPreview(previewJson({ status: 'decided', allowed: false }))!;
    expect(previewBlockText(decided)).toContain('已經決定過');
  });

  it('打 conflict-preview 並帶 decision', async () => {
    const calls: Call[] = [];
    const result = await fetchConflictPreview(fakeFetch(200, previewJson(), calls), '01HZX', 'later_prevails');
    expect(calls).toEqual([{ url: '/api/desk/ownership/01HZX/conflict-preview', body: { decision: 'later_prevails' } }]);
    expect(result.kind).toBe('ok');
  });

  it('網路、權限、找不到與無法辨識的回應各有一句說明', async () => {
    expect(await fetchConflictPreview(throwingFetch, 'x', 'coexist')).toEqual({ kind: 'failure', message: CONFLICT_NETWORK_ERROR_MESSAGE });
    expect(await fetchConflictPreview(fakeFetch(403, { error: 'x' }), 'x', 'coexist')).toMatchObject({ kind: 'failure', message: expect.stringContaining('平台營運者') });
    expect(await fetchConflictPreview(fakeFetch(404, {}), 'x', 'coexist')).toMatchObject({ kind: 'failure', message: expect.stringContaining('找不到') });
    expect(await fetchConflictPreview(fakeFetch(200, { data: {} }), 'x', 'coexist')).toMatchObject({ kind: 'failure', message: expect.stringContaining('無法辨識') });
  });
});

describe('決定', () => {
  it('成功時回決定與兩個數字，沒有數字當成 0', async () => {
    const calls: Call[] = [];
    const body = { decision: 'later_prevails', reason: 'x', confirm_ownership_change: true };
    const result = await sendConflictDecision(
      fakeFetch(200, { data: { decision: 'later_prevails', affected_case_count: 3, lapsed_count: 2 } }, calls),
      '01HZX',
      body,
    );
    expect(calls).toEqual([{ url: '/api/desk/ownership/01HZX/conflict-decision', body }]);
    expect(result).toEqual({ kind: 'decided', decision: 'later_prevails', affectedCaseCount: 3, lapsedCount: 2 });
    const bare = await sendConflictDecision(fakeFetch(200, { data: { decision: 'coexist' } }), 'x', {});
    expect(bare).toEqual({ kind: 'decided', decision: 'coexist', affectedCaseCount: 0, lapsedCount: 0 });
  });

  it('409 的三個錯誤碼與沒帶確認，各回對應的說明', () => {
    for (const code of ['draft_older_than_roster', 'coexist_roster_mismatch', 'conflict_needs_reopen', 'ownership_change_unconfirmed'] as const) {
      expect(classifyDecisionFailure(409, { error: '伺服器的文字', code })).toEqual({ kind: 'blocked', code, message: CONFLICT_BLOCK_EXPLANATIONS[code] });
    }
  });

  it('409 沒有錯誤碼：已決定過顯示固定說明，資料庫拒絕顯示原因並說明畫面會更新', () => {
    const decided = classifyDecisionFailure(409, { error: '這個衝突已經決定過' });
    expect(decided).toMatchObject({ kind: 'resolved', message: expect.stringContaining('已經決定過') });
    const rejected = classifyDecisionFailure(409, { error: '節點的狀態已變' });
    expect(rejected).toEqual({ kind: 'resolved', message: '節點的狀態已變。畫面已更新為最新狀態。' });
  });

  it('409 不認識的錯誤碼不顯示伺服器的錯誤碼', () => {
    expect(classifyDecisionFailure(409, { error: 'x', code: 'something_else' })).toMatchObject({ kind: 'resolved' });
  });

  it('400 的欄位錯誤回該欄位，其他狀態回一般說明', () => {
    expect(classifyDecisionFailure(400, { error: '請填決定的理由', field: 'reason' })).toEqual({ kind: 'field', field: 'reason', message: '請填決定的理由' });
    expect(classifyDecisionFailure(400, { error: 'x', field: 'unknown' })).toMatchObject({ kind: 'other' });
    expect(classifyDecisionFailure(403, {})).toMatchObject({ kind: 'other', message: expect.stringContaining('平台營運者') });
    expect(classifyDecisionFailure(404, {})).toMatchObject({ kind: 'other', message: expect.stringContaining('找不到') });
    expect(classifyDecisionFailure(500, {})).toMatchObject({ kind: 'other', message: '決定失敗。請稍後再送出一次。' });
  });

  it('409 經 fetch 回來時一樣分類，網路錯誤回一般說明', async () => {
    const blocked = await sendConflictDecision(fakeFetch(409, { error: 'x', code: 'draft_older_than_roster' }), 'x', {});
    expect(blocked).toEqual({ kind: 'failure', failure: { kind: 'blocked', code: 'draft_older_than_roster', message: blockExplanation('draft_older_than_roster') } });
    expect(await sendConflictDecision(throwingFetch, 'x', {})).toEqual({ kind: 'failure', failure: { kind: 'other', message: CONFLICT_NETWORK_ERROR_MESSAGE } });
  });

  it('成功回應的決定無法辨識時，當成已更新並請營運者確認', async () => {
    const result = await sendConflictDecision(fakeFetch(200, { data: {} }), 'x', {});
    expect(result).toMatchObject({ kind: 'failure', failure: { kind: 'resolved' } });
  });

  it('成功的說明：只有後來的成立寫出失效的節點數與案件數', () => {
    expect(decidedReport({ decision: 'later_prevails', affectedCaseCount: 3, lapsedCount: 2 })).toContain('失效的節點有 2 個，進行中的案件有 3 個');
    expect(decidedReport({ decision: 'coexist', affectedCaseCount: 0, lapsedCount: 0 })).not.toContain('失效');
  });
});

describe('聯絡紀錄', () => {
  it('201 回已記錄，body 原樣送出', async () => {
    const calls: Call[] = [];
    const body = { target: 'earlier', channel: 'phone', outcome: '已聯絡' };
    expect(await sendContact(fakeFetch(201, { data: { id: 'x' } }, calls), '01HZX', body)).toEqual({ kind: 'recorded' });
    expect(calls).toEqual([{ url: '/api/desk/ownership/01HZX/contacts', body }]);
  });

  it('400 回欄位，其他錯誤回一般說明', async () => {
    expect(await sendContact(fakeFetch(400, { error: '聯絡時間不得晚於現在', field: 'contactedAt' }), 'x', {})).toEqual({
      kind: 'failure',
      failure: { kind: 'field', field: 'contactedAt', message: '聯絡時間不得晚於現在' },
    });
    expect(await sendContact(fakeFetch(500, {}), 'x', {})).toMatchObject({ kind: 'failure', failure: { kind: 'other' } });
    expect(await sendContact(throwingFetch, 'x', {})).toEqual({ kind: 'failure', failure: { kind: 'other', message: CONFLICT_NETWORK_ERROR_MESSAGE } });
  });
});
