import { describe, expect, it } from 'vitest';
import { publicCaseMembers } from './case-detail-public';
import type { CaseMemberRecord } from './case-store';

const member = (partyId: string, relation: CaseMemberRecord['relation'], email: string): CaseMemberRecord => ({
  id: `m-${partyId}`,
  caseId: 'c1',
  partyId,
  relation,
  displayName: `姓名-${partyId}`,
  email,
  validFrom: '2026-01-01T00:00:00.000Z',
  validUntil: null,
});

describe('publicCaseMembers（#1377）', () => {
  const members = [member('p1', 'lessee', 'lessee@example.com'), member('p2', 'owner', 'owner@example.com')];

  it('主辦組織看到所有成員的 email', () => {
    expect(publicCaseMembers(members, { isHost: true, partyId: 'x' }).map((m) => m.email)).toEqual(['lessee@example.com', 'owner@example.com']);
  });

  it('別的組織的成員：只看到自己的 email，其他成員的 email 是 null，關係與姓名照給', () => {
    const view = publicCaseMembers(members, { isHost: false, partyId: 'p2' });
    expect(view.map((m) => m.email)).toEqual([null, 'owner@example.com']);
    expect(view.map((m) => [m.relation, m.displayName])).toEqual([['lessee', '姓名-p1'], ['owner', '姓名-p2']]);
    expect(JSON.stringify(view)).not.toContain('lessee@example.com');
  });
});
