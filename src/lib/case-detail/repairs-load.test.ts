import { describe, expect, it } from 'vitest';
import type { ApiResult, RepairListData } from '@/components/repairs/repair-api';
import { applyLoadResult, createLatestGate, type RepairsLoad } from './repairs-load';

// 修繕區的載入狀態（#1107）：重新載入失敗時保留上一次的資料並顯示原因；舊回應不得蓋掉新資料。

const data = (n: number): RepairListData => ({ views: Array.from({ length: n }, () => ({}) as never), annexRows: [], meta: { canManage: true, canForward: false, canOwnerHandle: false } });
const ok = (n: number): ApiResult<RepairListData> => ({ ok: true, data: data(n) });
const fail = (message: string): ApiResult<RepairListData> => ({ ok: false, status: 500, code: null, message });

describe('applyLoadResult', () => {
  it('第一次載入成功：ready', () => {
    const next = applyLoadResult({ status: 'loading' }, ok(2));
    expect(next.status).toBe('ready');
    if (next.status === 'ready') expect(next.views).toHaveLength(2);
  });
  it('第一次載入失敗：unavailable，帶原因', () => {
    expect(applyLoadResult({ status: 'loading' }, fail('伺服器忙線'))).toEqual({ status: 'unavailable', message: '伺服器忙線' });
  });
  it('重新載入失敗：保留上一次的資料，加上失敗原因', () => {
    const prev = applyLoadResult({ status: 'loading' }, ok(3));
    const next = applyLoadResult(prev, fail('網路中斷'));
    expect(next.status).toBe('ready');
    if (next.status === 'ready') {
      expect(next.views).toHaveLength(3);
      expect(next.reloadError).toBe('網路中斷');
    }
  });
  it('重新載入成功：清掉失敗原因', () => {
    const failed = applyLoadResult(applyLoadResult({ status: 'loading' }, ok(1)), fail('x'));
    const next: RepairsLoad = applyLoadResult(failed, ok(4));
    expect(next.status === 'ready' && next.reloadError).toBeUndefined();
    expect(next.status === 'ready' && next.views.length).toBe(4);
  });
});

describe('createLatestGate：只認最後送出的那一次', () => {
  it('較早送出的回應晚到時，判為過期', () => {
    const gate = createLatestGate();
    const first = gate.next();
    const second = gate.next();
    expect(gate.isLatest(first)).toBe(false);
    expect(gate.isLatest(second)).toBe(true);
  });
  it('停用後（離開頁面）所有回應都過期', () => {
    const gate = createLatestGate();
    const t = gate.next();
    gate.close();
    expect(gate.isLatest(t)).toBe(false);
  });
});
