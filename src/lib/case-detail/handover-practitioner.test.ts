import { describe, expect, it } from 'vitest';
import type { SeatOption, SeatOptions } from '@/lib/practitioner-assignment/service';
import { pickEntity, pickPartySigner, pickPractitioner, assignmentOf, pickableSeats } from './handover-practitioner';
import { practitionerChoiceOf } from '@/components/inspection/certificate-view';

// 點交證明送簽時選專任管理人員（#1100）：選單狀態的轉換。API 的形狀在 certificate-api.test.ts。

const seat = (over: Partial<SeatOption> = {}): SeatOption => ({ ruleId: 'seat-1', label: '專任管理人員', partyRole: 'party_b', licenseKind: 'management', entities: [], ...over });
const available = (seats: SeatOption[]): SeatOptions => ({ available: true, registryKind: 'live', seats });

describe('選專任管理人員的狀態轉換', () => {
  it('選執業主體會清掉原本的人員與簽署人', () => {
    const first = pickEntity([], 'seat-1', 'E1');
    const withPerson = pickPartySigner(pickPractitioner(first, 'seat-1', 'PR1'), 'seat-1', 'S1');
    expect(assignmentOf(withPerson, 'seat-1')).toEqual({ slot: 'seat-1', entityId: 'E1', practitionerId: 'PR1', partySignerId: 'S1' });
    const changed = pickEntity(withPerson, 'seat-1', 'E2');
    expect(changed).toEqual([{ slot: 'seat-1', entityId: 'E2', practitionerId: '', partySignerId: null }]);
  });

  it('還沒選執業主體就選人員，不產生指派', () => {
    expect(pickPractitioner([], 'seat-1', 'PR1')).toEqual([]);
    expect(pickPartySigner([], 'seat-1', 'S1')).toEqual([]);
  });

  it('選好執業主體與人員後，送簽帶出 practitioner；只選主體時是 null（沿用合約）', () => {
    const entityOnly = pickEntity([], 'seat-1', 'E1');
    expect(practitionerChoiceOf(entityOnly)).toBeNull();
    const done = pickPractitioner(entityOnly, 'seat-1', 'PR1');
    expect(practitionerChoiceOf(done)).toEqual({ entityId: 'E1', practitionerId: 'PR1', partySignerId: null });
  });

  it('不同席位互不影響', () => {
    const list = pickEntity(pickEntity([], 'seat-1', 'E1'), 'seat-2', 'E9');
    expect(list).toHaveLength(2);
    expect(assignmentOf(list, 'seat-1')?.entityId).toBe('E1');
  });
});

describe('哪些席位要在畫面上選', () => {
  it('經紀人席位（別的組織指派）不列；候選清單不可用或沒有席位時沒有可選的', () => {
    expect(pickableSeats(available([seat({ ruleId: 'a' }), seat({ ruleId: 'b', external: true })])).map((s) => s.ruleId)).toEqual(['a']);
    expect(pickableSeats({ available: false, reason: 'x' })).toEqual([]);
    expect(pickableSeats(available([]))).toEqual([]);
  });
});
