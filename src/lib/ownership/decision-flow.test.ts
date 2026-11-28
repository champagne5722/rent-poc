import { describe, expect, it, vi } from 'vitest';
import {
  buildDecisionCore,
  classifyFailure,
  confirmDecision,
  decisionBody,
  fetchPreview,
  previewBody,
  reportDecision,
  type DecisionCore,
} from './decision-flow';
import { HELD_MESSAGE } from './messages';
import { DECISION_RESULT_TEXT, OUTCOME_DIFFERS_TEXT, type OutcomePreviewView } from './outcome-display';
import type { RosterInput } from './roster';

// 審核台「送出判定」的流程（MIL-225 畫面段 U1）：預覽、確認、判定、409 後重新預覽。
// 專案沒有 DOM 測試環境，流程寫成純函式加注入的 fetcher，在這裡腳本化回應。

const ITEM = '01JITEM000000000000000001';
const roster: RosterInput = {
  printed_on: '2026-11-20',
  ownership_type: 'common',
  rows: [
    { registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: false },
    { registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, is_applicant: true },
  ],
};
const core: DecisionCore = buildDecisionCore({ keyMatch: true, holderMatch: true, roster, holderMasked: '' });

type Scripted = { status: number; json: unknown } | 'network';

/** 依序回應的 fetcher。每次呼叫記下網址與 body。 */
function scripted(responses: Scripted[]) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  let i = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    const next = responses[i++];
    if (next === undefined) throw new Error('沒有腳本化的回應了');
    if (next === 'network') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(next.json), { status: next.status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

const previewOk = (outcome: string, extra: Record<string, unknown> = {}): Scripted => ({ status: 200, json: { data: { outcome, ...extra } } });
const decisionOk = (outcome: string, extra: Record<string, unknown> = {}): Scripted => ({ status: 200, json: { data: { outcome, ...extra } } });
const unconfirmed: Scripted = { status: 409, json: { error: '所有權變更必須先確認', code: 'ownership_change_unconfirmed' } };
const view = (outcome: OutcomePreviewView['outcome'], extra: Partial<OutcomePreviewView> = {}): OutcomePreviewView => ({ outcome, ...extra });

describe('buildDecisionCore 與 body', () => {
  it('兩項都相符時帶所有權部，不帶 holder_masked', () => {
    expect(core).toEqual({ key_match: true, holder_match: true, roster });
  });

  it('任一項不符時帶 holder_masked，不帶所有權部', () => {
    const c = buildDecisionCore({ keyMatch: false, holderMatch: true, roster: null, holderMasked: '王○明' });
    expect(c).toEqual({ key_match: false, holder_match: true, holder_masked: '王○明' });
  });

  it('預覽的 body 不帶 reason，也不帶 confirm_ownership_change', () => {
    const body = previewBody(core) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['holder_match', 'key_match', 'roster']);
  });

  it('判定的 body 帶 reason', () => {
    expect(decisionBody(core, '謄本相符', view('establish'))).toEqual({ ...core, reason: '謄本相符' });
  });

  it('只有所有權變更才帶 confirm_ownership_change: true', () => {
    for (const outcome of ['establish', 'join', 'conflict', 'failed', 'held'] as const) {
      expect(decisionBody(core, 'r', view(outcome))).not.toHaveProperty('confirm_ownership_change');
    }
    expect(decisionBody(core, 'r', view('ownership_change'))).toHaveProperty('confirm_ownership_change', true);
  });
});

describe('fetchPreview', () => {
  it('打預覽 route，回六種結果之一', async () => {
    const { fetcher, calls } = scripted([previewOk('join')]);
    const result = await fetchPreview(fetcher, ITEM, core);
    expect(result).toEqual({ kind: 'ok', preview: { outcome: 'join' } });
    expect(calls[0].url).toBe(`/api/desk/ownership/${ITEM}/preview`);
    expect(calls[0].body).not.toHaveProperty('reason');
  });

  it('所有權變更帶兩個數字', async () => {
    const { fetcher } = scripted([previewOk('ownership_change', { lapsing_org_count: 2, active_case_count: 3 })]);
    expect(await fetchPreview(fetcher, ITEM, core)).toEqual({ kind: 'ok', preview: { outcome: 'ownership_change', lapsingOrgCount: 2, activeCaseCount: 3 } });
  });

  it('現在的後端沒有兩個數字時照樣成功', async () => {
    const { fetcher } = scripted([previewOk('ownership_change')]);
    expect(await fetchPreview(fetcher, ITEM, core)).toEqual({ kind: 'ok', preview: { outcome: 'ownership_change' } });
  });

  it('網路錯誤是失敗', async () => {
    const { fetcher } = scripted(['network']);
    const result = await fetchPreview(fetcher, ITEM, core);
    expect(result.kind).toBe('failure');
    expect(result.kind === 'failure' && result.failure.kind === 'other' && result.failure.message).toContain('網路發生問題');
  });

  it('4xx 是失敗，roster 的 400 對到欄位', async () => {
    const { fetcher } = scripted([{ status: 400, json: { error: '各列應有部分合計必須等於 1', field: 'roster', code: 'shares_sum' } }]);
    const result = await fetchPreview(fetcher, ITEM, core);
    expect(result.kind === 'failure' && result.failure.kind).toBe('roster');
  });

  it('結果無法辨識時當成失敗', async () => {
    const { fetcher } = scripted([previewOk('merged')]);
    const result = await fetchPreview(fetcher, ITEM, core);
    expect(result.kind === 'failure' && result.failure.kind === 'other' && result.failure.message).toContain('無法辨識');
  });
});

describe('classifyFailure', () => {
  it('判定欄位的 400', () => {
    expect(classifyFailure(400, { error: '請填判定理由', field: 'reason' }, 'decision')).toEqual({ kind: 'field', field: 'reason', message: '請填判定理由' });
  });

  it('409 是已判定過', () => {
    const f = classifyFailure(409, { error: '這個項目已經判定過' }, 'preview');
    expect(f.kind).toBe('resolved');
  });

  it('401、403、404', () => {
    expect(classifyFailure(401, {}, 'preview').kind).toBe('forbidden');
    expect(classifyFailure(403, {}, 'decision').kind).toBe('forbidden');
    expect(classifyFailure(404, {}, 'decision').kind).toBe('not_found');
  });

  it('其他錯誤依動作顯示預設文字', () => {
    expect(classifyFailure(500, {}, 'preview')).toEqual({ kind: 'other', message: '預覽失敗。請稍後再送出一次。' });
    expect(classifyFailure(500, {}, 'decision')).toEqual({ kind: 'other', message: '判定失敗。請稍後再送出一次。' });
  });
});

describe('confirmDecision', () => {
  const run = (fetcher: typeof fetch, preview: OutcomePreviewView, ownershipChangeChecked = false) =>
    confirmDecision({ fetcher, itemId: ITEM, core, reason: '謄本相符', preview, ownershipChangeChecked });

  it('成立：判定 verified，與預覽相同，回審核台', async () => {
    const { fetcher, calls } = scripted([decisionOk('verified')]);
    const result = await run(fetcher, view('establish'));
    expect(result).toEqual({ kind: 'recorded', report: { level: 'success', text: DECISION_RESULT_TEXT.verified, next: 'desk', differs: false } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/api/desk/ownership/${ITEM}/decision`);
    expect(calls[0].body).toMatchObject({ reason: '謄本相符', key_match: true, holder_match: true });
    expect(calls[0].body).not.toHaveProperty('confirm_ownership_change');
  });

  it('所有權變更沒勾核取方塊時不送出', async () => {
    const { fetcher, calls } = scripted([]);
    expect(await run(fetcher, view('ownership_change'), false)).toEqual({ kind: 'needs_check' });
    expect(calls).toHaveLength(0);
  });

  it('所有權變更勾了核取方塊：送出 confirm_ownership_change: true', async () => {
    const { fetcher, calls } = scripted([decisionOk('verified')]);
    const result = await run(fetcher, view('ownership_change', { lapsingOrgCount: 1, activeCaseCount: 2 }), true);
    expect(result.kind).toBe('recorded');
    expect(calls[0].body).toHaveProperty('confirm_ownership_change', true);
  });

  it('其他結果即使有勾也不帶 confirm_ownership_change', async () => {
    const { fetcher, calls } = scripted([decisionOk('verified')]);
    await run(fetcher, view('join'), true);
    expect(calls[0].body).not.toHaveProperty('confirm_ownership_change');
  });

  it('個案：預覽 conflict，判定回 held，與預覽相同，留在這一頁', async () => {
    const { fetcher } = scripted([decisionOk('held', { message: HELD_MESSAGE })]);
    const result = await run(fetcher, view('conflict'));
    expect(result).toEqual({ kind: 'recorded', report: { level: 'info', text: HELD_MESSAGE, next: 'refresh', differs: false } });
  });

  it('不符：預覽 failed，判定回 failed', async () => {
    const { fetcher } = scripted([decisionOk('failed')]);
    const result = await run(fetcher, view('failed'));
    expect(result.kind === 'recorded' && result.report.text).toBe(DECISION_RESULT_TEXT.failed);
  });

  it('409 ownership_change_unconfirmed：重新打預覽，回到確認的步驟', async () => {
    const { fetcher, calls } = scripted([unconfirmed, previewOk('ownership_change', { lapsing_org_count: 1, active_case_count: 4 })]);
    const result = await run(fetcher, view('join'));
    expect(result).toEqual({ kind: 'repreview', preview: { outcome: 'ownership_change', lapsingOrgCount: 1, activeCaseCount: 4 } });
    expect(calls.map((c) => c.url)).toEqual([`/api/desk/ownership/${ITEM}/decision`, `/api/desk/ownership/${ITEM}/preview`]);
    expect(calls[1].body).not.toHaveProperty('reason');
    expect(calls[1].body).not.toHaveProperty('confirm_ownership_change');
  });

  it('重新預覽之後勾了核取方塊再確認，這一次帶 confirm_ownership_change', async () => {
    const { fetcher, calls } = scripted([unconfirmed, previewOk('ownership_change'), decisionOk('verified')]);
    const first = await run(fetcher, view('join'));
    expect(first.kind).toBe('repreview');
    const preview = first.kind === 'repreview' ? first.preview : view('join');
    const second = await run(fetcher, preview, true);
    expect(second.kind).toBe('recorded');
    expect(calls[0].body).not.toHaveProperty('confirm_ownership_change');
    expect(calls[2].body).toHaveProperty('confirm_ownership_change', true);
  });

  it('409 之後重新預覽失敗：回報預覽的失敗', async () => {
    const { fetcher } = scripted([unconfirmed, 'network']);
    const result = await run(fetcher, view('establish'));
    expect(result.kind).toBe('failure');
  });

  it('其他 409（已判定過）不重新預覽', async () => {
    const { fetcher, calls } = scripted([{ status: 409, json: { error: '這個項目已經判定過' } }]);
    const result = await run(fetcher, view('establish'));
    expect(result.kind === 'failure' && result.failure.kind).toBe('resolved');
    expect(calls).toHaveLength(1);
  });

  it('欄位的 400 與網路錯誤', async () => {
    const { fetcher } = scripted([{ status: 400, json: { error: '請填判定理由', field: 'reason' } }, 'network']);
    const field = await run(fetcher, view('establish'));
    expect(field.kind === 'failure' && field.failure.kind).toBe('field');
    const net = await run(fetcher, view('establish'));
    expect(net.kind === 'failure' && net.failure.kind).toBe('other');
  });

  it('判定的結果無法辨識時當成已判定，畫面更新成最新狀態', async () => {
    const { fetcher } = scripted([decisionOk('weird')]);
    const result = await run(fetcher, view('establish'));
    expect(result.kind === 'failure' && result.failure.kind).toBe('resolved');
  });
});

describe('reportDecision：實際結果與預覽不同時只顯示實際的結果', () => {
  it('預覽是 join，實際回 held：顯示 held 的文字，不顯示加入的文字', () => {
    const report = reportDecision(view('join'), 'held', null);
    expect(report.differs).toBe(true);
    expect(report.level).toBe('warning');
    expect(report.text).toBe(`${OUTCOME_DIFFERS_TEXT}${HELD_MESSAGE}`);
    expect(report.text).not.toContain('加入');
    expect(report.next).toBe('refresh');
  });

  it('現在的後端：預覽是 ownership_change，實際開個案回 held', () => {
    const report = reportDecision(view('ownership_change', { lapsingOrgCount: 1, activeCaseCount: 1 }), 'held', '伺服器的說明');
    expect(report.differs).toBe(true);
    expect(report.text).toBe(`${OUTCOME_DIFFERS_TEXT}伺服器的說明`);
    expect(report.text).not.toContain('失效');
  });

  it('預覽是 establish，實際是 failed', () => {
    const report = reportDecision(view('establish'), 'failed', null);
    expect(report.differs).toBe(true);
    expect(report.text).toBe(`${OUTCOME_DIFFERS_TEXT}${DECISION_RESULT_TEXT.failed}`);
  });

  it('與預覽相同時沒有「實際結果與預覽不同」這句', () => {
    expect(reportDecision(view('join'), 'verified', null).text).toBe(DECISION_RESULT_TEXT.verified);
    expect(reportDecision(view('conflict'), 'held', null).text).toBe(HELD_MESSAGE);
  });
});
