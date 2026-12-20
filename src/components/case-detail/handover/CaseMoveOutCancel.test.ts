// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { InspectionView } from '@/lib/inspection-records/types';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { HandoverBody, type HandoverBodyProps } from './CaseHandover';
import CaseMoveOutCancel, { canCancelMoveOut, type MoveOutRecordState } from './CaseMoveOutCancel';

// 取消退租（#1043，R10）：入口什麼時候出現。網路呼叫的形狀在 move-out-api.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

describe('canCancelMoveOut', () => {
  it('退租中：沒有退租點交、草稿、待承租人確認都能取消', () => {
    expect(canCancelMoveOut('move_out', undefined)).toBe(true);
    expect(canCancelMoveOut('move_out', 'draft')).toBe(true);
    expect(canCancelMoveOut('move_out', 'pending_lessee_confirmation')).toBe(true);
  });
  it('已確認與視為完成：不能取消', () => {
    expect(canCancelMoveOut('move_out', 'confirmed')).toBe(false);
    expect(canCancelMoveOut('move_out', 'deemed_completed')).toBe(false);
  });
  it('不在退租中：沒有取消', () => {
    expect(canCancelMoveOut('active', 'draft')).toBe(false);
    expect(canCancelMoveOut('settling', undefined)).toBe(false);
  });
});

const view = (state: MoveOutRecordState): InspectionView =>
  ({
    record: {
      id: 'I-move_out', caseId: 'C1', kind: 'move_out', state, inspectedOn: '2026-12-01', meters: { electricity: 100, gas: 20, water: null },
      rows: [{ rowNo: 0, movableId: 'MV1', provider: 'lessor', name: '冷氣', quantity: 1, repair: 'lessor', condition: '正常', note: '' }],
      note: '', createdByPartyId: 'P3', createdAt: '2026-12-01T00:00:00Z', submittedAt: null, confirmedAt: null, deemedCompletedAt: null, deemedNoticeId: null,
    },
    photos: [], supplements: [], confirmations: [], progress: { requiredCount: 1, confirmedCount: 0 },
    demand: { notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false }, comparison: null, certificateExternalCompletion: null,
  }) as unknown as InspectionView;
const body = (over: Partial<HandoverBodyProps>) =>
  renderToStaticMarkup(
    createElement(HandoverBody, {
      caseId: 'C1', caseKind: 'lease', caseState: 'move_out', businessType: 'self_managed', members: [], creating: null, createFailure: null,
      onCreate: () => undefined, onChanged: () => undefined, onChangedCase: () => undefined,
      load: { status: 'ready', views: [], canWrite: true },
      ...over,
    }),
  );

describe('點交區的入口', () => {
  it('退租點交待承租人確認：有「取消退租」按鈕', () => {
    expect(body({ load: { status: 'ready', views: [view('pending_lessee_confirmation')], canWrite: true } })).toMatch(/<button[^>]*>取消退租<\/button>/);
  });
  it('退租點交已確認：沒有取消', () => {
    expect(body({ load: { status: 'ready', views: [view('confirmed')], canWrite: true } })).not.toMatch(/<button[^>]*>取消退租<\/button>/);
  });
  it('不能寫入：沒有取消', () => {
    expect(body({ load: { status: 'ready', views: [], canWrite: false } })).not.toMatch(/<button[^>]*>取消退租<\/button>/);
  });
  it('生效中：沒有取消，有發起退租', () => {
    const html = body({ caseState: 'active' });
    expect(html).not.toMatch(/<button[^>]*>取消退租<\/button>/);
    expect(html).toContain('發起退租');
  });
  it('確認視窗在按下之前不出現；確認文字寫明已送出的會撤回', () => {
    expect(renderToStaticMarkup(createElement(CaseMoveOutCancel, { caseId: 'C1', onCancelled: () => undefined }))).not.toContain('role="alertdialog"');
    expect(MOVE_OUT_TEXT.cancelConfirmBody).toContain('撤回');
  });
});
