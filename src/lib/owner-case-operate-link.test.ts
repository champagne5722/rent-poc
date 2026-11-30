import { describe, expect, it } from 'vitest';
import { OWNER_CASE_OPERATE_LABEL, ownerCaseOperateLink } from './owner-case-operate-link';

// 屋主端唯讀案件頁的「前往操作」連結（MIL-268）。

describe('前往操作的顯示條件', () => {
  it('唯讀版本、目前的組織是主辦組織：連到後台的案件頁', () => {
    expect(ownerCaseOperateLink({ caseId: '01ABC', readOnly: true, isHost: true })).toEqual({
      href: '/cases/01ABC',
      label: OWNER_CASE_OPERATE_LABEL,
    });
  });

  it('屋主不是主辦組織（業者代管、包租、委託管理）：不顯示，後台頁也不會有操作', () => {
    expect(ownerCaseOperateLink({ caseId: '01ABC', readOnly: true, isHost: false })).toBeNull();
  });

  it('不是唯讀版本（後台案件頁自己）：不顯示，已經在能操作的頁面', () => {
    expect(ownerCaseOperateLink({ caseId: '01ABC', readOnly: false, isHost: true })).toBeNull();
    expect(ownerCaseOperateLink({ caseId: '01ABC', readOnly: false, isHost: false })).toBeNull();
  });

  it('標籤是「前往操作」', () => {
    expect(OWNER_CASE_OPERATE_LABEL).toBe('前往操作');
  });
});
