// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { TENANT_INSPECTION_TEXT } from '@/lib/labels/tenant-inspection-labels';
import { CERT_ID, MOVE_IN_ID, MOVE_OUT_ID, certificate, me, other, view } from './tenant-inspection-fixtures';
import {
  canConfirm,
  canSupplement,
  caseModeOf,
  certificateOfInspection,
  confirmationRowsOf,
  hasPendingForMe,
  inspectionOfKind,
  waitingDetailOf,
} from './tenant-inspection-view';

// 承租人「點交」分頁的判斷（MIL-141 畫面段 B）：入口顯示、確認進度、標籤的待確認、證明配對。

describe('案件狀態', () => {
  it('結案的四個狀態是唯讀，結算中單獨一類，其餘是一般', () => {
    for (const s of ['closed', 'aborted', 'terminated', 'expired']) expect(caseModeOf(s)).toBe('closed');
    expect(caseModeOf('settling')).toBe('settling');
    for (const s of ['active', 'move_out']) expect(caseModeOf(s)).toBe('open');
  });
});

describe('確認的入口', () => {
  const pending = view();

  it('生效中與退租中：待確認而且我還沒確認，有入口', () => {
    expect(canConfirm(pending, 'active')).toBe(true);
    expect(canConfirm(pending, 'move_out')).toBe(true);
  });

  it('結算中與結案後：隱藏', () => {
    for (const s of ['settling', 'closed', 'aborted', 'terminated', 'expired']) expect(canConfirm(pending, s)).toBe(false);
  });

  it('我已確認：隱藏，多位承租人還在等別人時也一樣', () => {
    expect(canConfirm(view({ confirmations: [me()], required: 2 }), 'active')).toBe(false);
  });

  it('別的承租人已確認、我還沒：仍有入口', () => {
    expect(canConfirm(view({ confirmations: [other()], required: 2 }), 'active')).toBe(true);
  });

  it('已確認與視為完成的紀錄：隱藏', () => {
    expect(canConfirm(view({ state: 'confirmed', confirmations: [me()] }), 'active')).toBe(false);
    expect(canConfirm(view({ state: 'deemed_completed' }), 'move_out')).toBe(false);
  });
});

describe('補充紀錄的入口', () => {
  it('生效中、退租中、結算中都有，結案後沒有', () => {
    for (const s of ['active', 'move_out', 'settling']) expect(canSupplement(view(), s)).toBe(true);
    for (const s of ['closed', 'aborted', 'terminated', 'expired']) expect(canSupplement(view(), s)).toBe(false);
  });

  it('待確認、已確認、視為完成都有。草稿沒有（承租人讀不到草稿）', () => {
    for (const state of ['pending_lessee_confirmation', 'confirmed', 'deemed_completed'] as const) expect(canSupplement(view({ state }), 'active')).toBe(true);
    expect(canSupplement(view({ state: 'draft' }), 'active')).toBe(false);
  });
});

describe('分頁標籤的待確認', () => {
  it('有一份紀錄在等我確認就有', () => {
    expect(hasPendingForMe([view()], 'active')).toBe(true);
    expect(hasPendingForMe([view({ state: 'confirmed', confirmations: [me()] }), view({ id: MOVE_OUT_ID, kind: 'move_out' })], 'move_out')).toBe(true);
  });

  it('我已確認、沒有紀錄、結算中：都沒有', () => {
    expect(hasPendingForMe([view({ confirmations: [me()], required: 2 })], 'active')).toBe(false);
    expect(hasPendingForMe([], 'active')).toBe(false);
    expect(hasPendingForMe([view()], 'settling')).toBe(false);
  });
});

describe('確認進度', () => {
  it('一位承租人還沒確認：只有「你」一列', () => {
    expect(confirmationRowsOf(view(), 'lessee')).toEqual([{ key: 'me-pending', name: '你', relation: 'lessee', confirmedAt: null }]);
  });

  it('我已確認、另一位還沒：已確認的我加一列「其他承租人」，不顯示別人的名字', () => {
    const rows = confirmationRowsOf(view({ confirmations: [me()], required: 2 }), 'lessee');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: '王承租', relation: 'lessee', isMe: true });
    expect(rows[1]).toEqual({ key: 'other-pending-0', name: TENANT_INSPECTION_TEXT.otherPendingName, relation: null, confirmedAt: null });
  });

  it('別人已確認、我還沒：別人的名字與關係照列，加上「你」', () => {
    const rows = confirmationRowsOf(view({ confirmations: [other()], required: 2 }), 'lessee');
    expect(rows.map((r) => r.name)).toEqual(['林共同', '你']);
    expect(rows[0].isMe).toBe(false);
  });

  it('三位承租人只有一位確認：我之外還有一列「其他承租人」，總列數等於必須確認的人數', () => {
    const rows = confirmationRowsOf(view({ confirmations: [other()], required: 3 }), 'co_lessee');
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.confirmedAt === null)).toHaveLength(2);
    expect(rows.find((r) => r.key === 'me-pending')?.relation).toBe('co_lessee');
  });

  it('全部確認：沒有尚未確認的列', () => {
    const rows = confirmationRowsOf(view({ state: 'confirmed', confirmations: [me(), other()], required: 2 }), 'lessee');
    expect(rows.every((r) => r.confirmedAt !== null)).toBe(true);
  });

  it('視為完成：沒確認的人仍列為尚未確認', () => {
    const rows = confirmationRowsOf(view({ state: 'deemed_completed', required: 2, confirmations: [other()] }), 'lessee');
    expect(rows.filter((r) => r.confirmedAt === null)).toHaveLength(1);
  });

  it('人數不一致時不產生負數列', () => {
    expect(confirmationRowsOf(view({ confirmations: [me(), other()], required: 1 }), 'lessee')).toHaveLength(2);
  });
});

describe('待確認的說明', () => {
  it('能確認：請看過再確認', () => {
    expect(waitingDetailOf(view(), 'active')).toBe(TENANT_INSPECTION_TEXT.waitingDetail);
  });

  it('我已確認：等其他承租人', () => {
    expect(waitingDetailOf(view({ confirmations: [me()], required: 2 }), 'active')).toBe(TENANT_INSPECTION_TEXT.waitingMineDone);
  });

  it('結算中與結案後：說明不能再確認的原因', () => {
    expect(waitingDetailOf(view(), 'settling')).toBe(TENANT_INSPECTION_TEXT.waitingSettling);
    expect(waitingDetailOf(view(), 'closed')).toBe(TENANT_INSPECTION_TEXT.waitingClosed);
  });
});

describe('找紀錄與證明', () => {
  it('依種類找；沒有該種是 undefined', () => {
    const views = [view({ kind: 'move_in' })];
    expect(inspectionOfKind(views, 'move_in')?.record.id).toBe(MOVE_IN_ID);
    expect(inspectionOfKind(views, 'move_out')).toBeUndefined();
  });

  it('證明依點交紀錄配對，取最新的（列表由新到舊）；沒有是 null', () => {
    const newer = certificate({ id: 'NEWER', state: 'completed' });
    const older = certificate({ id: CERT_ID, state: 'lapsed' });
    expect(certificateOfInspection([newer, older], MOVE_OUT_ID)?.id).toBe('NEWER');
    expect(certificateOfInspection([newer], MOVE_IN_ID)).toBeNull();
    expect(certificateOfInspection([], MOVE_OUT_ID)).toBeNull();
  });
});
