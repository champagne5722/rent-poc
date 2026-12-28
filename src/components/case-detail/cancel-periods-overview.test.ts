// @vitest-environment node
import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import { caseCancelPeriods } from './case-panes';
import { PendingCancelPeriods } from './settlement/CaseCancelPeriods';

// 概況的取消應收期別（#1784）：退租中的代管租賃案件才掛載。屋主使用代辦帳號、不能登入時，管理員在這裡代為取消。
// 輪不輪到由元件讀 API 判定（prepaid-termination-proxy-owner.route.test.ts），這裡只驗掛載的條件與接線。

const detail = (over: Partial<CaseDetailView> = {}) => ({ id: 'C1', kind: 'lease', businessType: 'managed', state: 'move_out', scope: 'host', ...over }) as CaseDetailView;

describe('概況的取消應收期別', () => {
  it('退租中的代管租賃案件：掛載，帶案件編號', () => {
    const node = caseCancelPeriods(detail());
    expect(isValidElement(node) && node.type).toBe(PendingCancelPeriods);
    expect(isValidElement<{ caseId: string }>(node) && node.props.caseId).toBe('C1');
  });
  it.each([
    ['結算中（在結算頁籤取消）', { state: 'settling' }],
    ['生效中', { state: 'active' }],
    ['自管案件', { businessType: 'self_managed' }],
    ['包租案件', { kind: 'master_lease', businessType: null }],
    ['別的組織的成員', { scope: 'member' }],
  ])('%s：不掛載', (_name, over) => {
    expect(caseCancelPeriods(detail(over as Partial<CaseDetailView>))).toBeUndefined();
  });
  it('正式頁把它傳給案件詳情，概況有放', () => {
    expect(readRepoFile('src/app/cases/[id]/(detail)/page.tsx')).toContain('cancelPeriods={caseCancelPeriods(result.detail)}');
    expect(readRepoFile('src/components/case-detail/CaseDetailNext.tsx')).toMatch(/\{host && cancelPeriods\}/);
  });
});
