// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { InspectionView } from '@/lib/inspection-records/types';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { HandoverBody, type HandoverBodyProps } from './CaseHandover';
import { canCancelMoveOut, type MoveOutRecordState } from './CaseMoveOutCancel';
import CaseMoveOutReevaluate, { canReevaluateMoveOut } from './CaseMoveOutReevaluate';

// 重新檢查退租進度（#1720，PR #1740 盲審必改 1）：已經卡在退租中的案件，有權經手的人在點交頁按得到出口。
// 入口什麼時候出現在這裡驗；網路呼叫與「缺什麼」的文字在 move-out-api.test.ts；伺服器的行為在 case-move-out.route.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

const STATES: Array<MoveOutRecordState | undefined> = [undefined, 'draft', 'pending_lessee_confirmation', 'confirmed', 'deemed_completed'];

describe('canReevaluateMoveOut', () => {
  it('退租中，而且退租點交已確認或視為完成：能重新檢查', () => {
    expect(canReevaluateMoveOut('move_out', 'confirmed')).toBe(true);
    expect(canReevaluateMoveOut('move_out', 'deemed_completed')).toBe(true);
  });
  it('退租點交還沒完成：不顯示（這時的下一步是送出、確認或取消退租）', () => {
    for (const state of [undefined, 'draft', 'pending_lessee_confirmation'] as const) expect(canReevaluateMoveOut('move_out', state)).toBe(false);
  });
  it('不在退租中：不顯示', () => {
    for (const caseState of ['active', 'settling', 'closed', 'signing']) expect(canReevaluateMoveOut(caseState, 'confirmed')).toBe(false);
  });
  it('退租中的每一種退租點交狀態，取消退租與重新檢查剛好有一個：不會兩個都沒有', () => {
    for (const state of STATES) expect([state, canCancelMoveOut('move_out', state) !== canReevaluateMoveOut('move_out', state)]).toEqual([state, true]);
  });
});

const view = (state: MoveOutRecordState): InspectionView =>
  ({
    record: {
      id: 'I-move_out', caseId: 'C1', kind: 'move_out', state, inspectedOn: '2026-12-01', meters: { electricity: 100, gas: 20, water: null },
      rows: [{ rowNo: 0, movableId: 'MV1', provider: 'lessor', name: '冷氣', quantity: 1, repair: 'lessor', condition: '正常', note: '' }],
      note: '', createdByPartyId: 'P3', createdAt: '2026-12-01T00:00:00Z', submittedAt: null, confirmedAt: null, deemedCompletedAt: null, deemedNoticeId: null,
    },
    photos: [], supplements: [], confirmations: [], progress: { requiredCount: 1, confirmedCount: 1 },
    demand: { notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false }, comparison: null, certificateExternalCompletion: null,
  }) as unknown as InspectionView;
const body = (over: Partial<HandoverBodyProps>) =>
  renderToStaticMarkup(
    createElement(HandoverBody, {
      caseId: 'C1', caseKind: 'lease', caseState: 'move_out', businessType: 'self_managed', members: [], creating: null, createFailure: null,
      onCreate: () => undefined, onChanged: () => undefined, onChangedCase: () => undefined,
      load: { status: 'ready', views: [view('confirmed')], canWrite: true },
      ...over,
    }),
  );
const BUTTON = new RegExp(`<button[^>]*>${MOVE_OUT_TEXT.reevaluateButton}</button>`);

describe('點交區的入口', () => {
  it('退租中、退租點交已確認、有寫入權限：有「重新檢查」按鈕與一句說明，沒有取消退租', () => {
    const html = body({});
    expect(html).toMatch(BUTTON);
    expect(html).toContain(MOVE_OUT_TEXT.reevaluateHint);
    expect(html).not.toMatch(/<button[^>]*>取消退租<\/button>/);
  });
  it('視為完成也有', () => {
    expect(body({ load: { status: 'ready', views: [view('deemed_completed')], canWrite: true } })).toMatch(BUTTON);
  });
  it('包租、轉租、租賃代管一樣有：按下後前提不足時寫明還缺點交證明', () => {
    expect(body({ caseKind: 'sublease', businessType: null })).toMatch(BUTTON);
    expect(body({ caseKind: 'master_lease', businessType: null })).toMatch(BUTTON);
    expect(body({ caseKind: 'lease', businessType: 'managed' })).toMatch(BUTTON);
  });
  it('不能寫入的人（唯讀角色、承租人）看不到', () => {
    expect(body({ load: { status: 'ready', views: [view('confirmed')], canWrite: false } })).not.toMatch(BUTTON);
  });
  it('退租點交待承租人確認、案件已進結算中、案件在生效中：都不顯示', () => {
    expect(body({ load: { status: 'ready', views: [view('pending_lessee_confirmation')], canWrite: true } })).not.toMatch(BUTTON);
    expect(body({ caseState: 'settling' })).not.toMatch(BUTTON);
    expect(body({ caseState: 'active' })).not.toMatch(BUTTON);
  });
  it('按鈕是次要按鈕，不是黑色的主要按鈕，也不是危險動作；按下之前沒有錯誤訊息', () => {
    const html = renderToStaticMarkup(createElement(CaseMoveOutReevaluate, { caseId: 'C1', onAdvanced: () => undefined }));
    expect(html).toMatch(/data-variant="outline"[^>]*>重新檢查<\/button>|<button[^>]*data-variant="outline"/);
    expect(html).not.toContain('role="alert"');
    expect(html).toContain(`aria-label="${MOVE_OUT_TEXT.reevaluateTitle}"`);
  });
});
