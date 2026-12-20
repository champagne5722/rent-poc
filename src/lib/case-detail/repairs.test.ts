import { describe, expect, it } from 'vitest';
import type { RepairListMeta, RepairView } from '@/lib/repairs/types';
import { repairActions, repairExportMode, repairsPaneVisible } from './repairs';

// 新版案件詳情「點交與修繕」頁籤的修繕部分（#1041，規格 #1028 的 R3、R4、R6）。誰能按什麼只看伺服器回的 meta 與紀錄狀態。

const view = (state: string, kind = 'repair'): Pick<RepairView, 'record'> => ({ record: { kind, state } as RepairView['record'] });
const meta = (over: Partial<RepairListMeta> = {}): RepairListMeta => ({ canManage: true, canForward: false, canOwnerHandle: false, ...over });

describe('repairActions：狀態只能往前，未完成的得取消', () => {
  it('已報修：開始處理、完成、取消', () => {
    expect(repairActions(view('reported'), meta())).toEqual(['start', 'complete', 'cancel']);
  });
  it('處理中：完成、取消（不能再開始）', () => {
    expect(repairActions(view('in_progress'), meta())).toEqual(['complete', 'cancel']);
  });
  it('已完成與已取消：沒有操作', () => {
    expect(repairActions(view('completed'), meta())).toEqual([]);
    expect(repairActions(view('cancelled'), meta())).toEqual([]);
  });
  it('唯讀（meta.canManage 為假，例如委託範圍不含修繕）：沒有任何操作', () => {
    expect(repairActions(view('reported'), meta({ canManage: false }))).toEqual([]);
  });
  it('已轉知屋主的紀錄不能改狀態', () => {
    expect(repairActions(view('reported', 'forwarded_to_owner'), meta())).toEqual([]);
  });
});

describe('repairExportMode：轉租的修繕紀錄匯出（R4）', () => {
  it('轉租、有紀錄、能管理：下載與寄給承租人', () => {
    expect(repairExportMode('sublease', meta(), 2)).toEqual({ download: true, send: true });
  });
  it('轉租、唯讀：只能下載', () => {
    expect(repairExportMode('sublease', meta({ canManage: false }), 2)).toEqual({ download: true, send: false });
  });
  it('沒有紀錄或不是轉租：不顯示', () => {
    expect(repairExportMode('sublease', meta(), 0)).toBeNull();
    expect(repairExportMode('lease', meta(), 2)).toBeNull();
    expect(repairExportMode('master_lease', meta(), 2)).toBeNull();
  });
});

describe('repairsPaneVisible', () => {
  it('租賃類案件生效中以後有修繕', () => {
    expect(repairsPaneVisible('lease', 'active')).toBe(true);
    expect(repairsPaneVisible('sublease', 'closed')).toBe(true);
  });
  it('委託類案件與生效前沒有', () => {
    expect(repairsPaneVisible('management', 'active')).toBe(false);
    expect(repairsPaneVisible('letting_mandate', 'active')).toBe(false);
    expect(repairsPaneVisible('lease', 'signing')).toBe(false);
  });
});
