import { describe, expect, it } from 'vitest';
import { deriveSubleaseNotice } from './index';

// 轉租案件生效後 30 日內書面通知出租人（條例第 29 條第 3 項，ADR-0112 決議 7）。

const at = (taipei: string) => new Date(`${taipei}+08:00`);
const FACTS = { effectiveOn: '2026-12-01', notifiedOn: null, lessorAcceptsElectronic: true };

describe('轉租通知的期限', () => {
  it('期限是生效日加 30 日', () => {
    expect(deriveSubleaseNotice(FACTS, at('2026-12-17T10:00:00'))).toEqual({ state: 'pending', dueOn: '2026-12-31', channel: 'electronic' });
  });

  it('跨月與閏年', () => {
    expect(deriveSubleaseNotice({ ...FACTS, effectiveOn: '2028-02-10' }, at('2028-02-11T10:00:00'))?.dueOn).toBe('2028-03-11');
  });

  it('期限當天還沒逾期，隔天的 0 點（台北）起逾期', () => {
    expect(deriveSubleaseNotice(FACTS, at('2026-12-31T23:59:59'))?.state).toBe('pending');
    expect(deriveSubleaseNotice(FACTS, at('2027-01-01T00:00:00'))?.state).toBe('overdue');
  });

  it('通知後就完成，不再逾期', () => {
    expect(deriveSubleaseNotice({ ...FACTS, notifiedOn: '2026-12-01' }, at('2027-03-01T10:00:00'))?.state).toBe('done');
  });

  it.each([false, null])('出租人沒有同意電子方式（%s）：改用紙本', (lessorAcceptsElectronic) => {
    expect(deriveSubleaseNotice({ ...FACTS, lessorAcceptsElectronic }, at('2026-12-17T10:00:00'))?.channel).toBe('paper');
  });

  it('轉租案件還沒生效：沒有通知的義務', () => {
    expect(deriveSubleaseNotice({ ...FACTS, effectiveOn: null }, at('2026-12-17T10:00:00'))).toBeNull();
  });
});
