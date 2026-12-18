import { describe, expect, it } from 'vitest';
import { ownerSessionFromContext } from './owner-session';
import type { RequestContext } from './request-context';

const ORG = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const PARTY = '01HZZZZZZZZZZZZZZZZZZZZZZB';
const USER = '01HZZZZZZZZZZZZZZZZZZZZZZC';

const org = (hasPracticeEntity: boolean): RequestContext => ({
  kind: 'org',
  orgId: ORG,
  hasPracticeEntity,
  userId: USER,
  partyId: PARTY,
  role: 'admin',
  requestId: 'r',
});

describe('ownerSessionFromContext（MIL-94 的回傳形狀）', () => {
  it('組織的 org 脈絡：回傳 partyId、ownerOrgId、displayName 三個欄位', () => {
    const session = ownerSessionFromContext(org(false), '王美玲');
    expect(session).toEqual({ partyId: PARTY, ownerOrgId: ORG, displayName: '王美玲' });
    expect(Object.keys(session!).sort()).toEqual(['displayName', 'ownerOrgId', 'partyId']);
  });

  it('有執業主體的組織也能持有資產，同樣有屋主身分（#855 丙段）', () => {
    expect(ownerSessionFromContext(org(true), '王美玲')).toEqual({ partyId: PARTY, ownerOrgId: ORG, displayName: '王美玲' });
  });

  it.each([
    ['承租人', { kind: 'party', userId: USER, partyId: PARTY, requestId: 'r' } as RequestContext],
    ['平台營運者', { kind: 'operator', userId: USER, partyId: PARTY, requestId: 'r' } as RequestContext],
  ])('%s 沒有屋主身分', (_name, rc) => {
    expect(ownerSessionFromContext(rc, '王美玲')).toBeNull();
  });
});
