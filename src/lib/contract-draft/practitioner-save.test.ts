import { describe, expect, it } from 'vitest';
import type { SeatOption, SeatOptions } from '@/lib/practitioner-assignment/service';
import { assignmentsToSave } from './practitioner-save';

// 草稿的執業人員指派什麼時候存（#1282）：PUT 整批取代，選到一半的席位不送，免得後端拒絕或存成半套。

const seat = (ruleId: string, over: Partial<SeatOption> = {}): SeatOption => ({ ruleId, label: ruleId, partyRole: 'party_a', licenseKind: 'management', entities: [], ...over });
const ready = (...seats: SeatOption[]): SeatOptions => ({ available: true, registryKind: 'live', seats });
const full = (slot: string, over = {}) => ({ slot, entityId: 'E1', practitionerId: 'P1', partySignerId: 'S1', ...over });

describe('assignmentsToSave', () => {
  it('每個席位都選完：回整批指派', () => {
    expect(assignmentsToSave(ready(seat('s1')), [full('s1')])).toEqual([full('s1')]);
  });

  it('席位還沒選執業人員：不存', () => {
    expect(assignmentsToSave(ready(seat('s1')), [full('s1', { practitionerId: '' })])).toBeNull();
  });

  it('需要當事人簽署人卻沒選：不存', () => {
    expect(assignmentsToSave(ready(seat('s1')), [full('s1', { partySignerId: null })])).toBeNull();
  });

  it('執業主體不是當事人的席位，不需要當事人簽署人', () => {
    const a = full('s1', { partySignerId: null });
    expect(assignmentsToSave(ready(seat('s1', { partyRole: null })), [a])).toEqual([a]);
  });

  it('席位完全沒選：不存', () => {
    expect(assignmentsToSave(ready(seat('s1')), [])).toBeNull();
  });

  it('同一人兼任多個席位：兩個席位各自選完就整批送', () => {
    const list = [full('s1'), full('s2', { entityId: 'E1' })];
    expect(assignmentsToSave(ready(seat('s1'), seat('s2')), list)).toEqual(list);
  });

  it('經紀人等由別人指派的席位不送，也不要求', () => {
    const list = [full('s1'), full('broker')];
    expect(assignmentsToSave(ready(seat('s1'), seat('broker', { external: true, partyRole: null })), list)).toEqual([full('s1')]);
  });

  it('沒有可選的席位或選項不可用：不存', () => {
    expect(assignmentsToSave({ available: false, reason: 'x' }, [full('s1')])).toBeNull();
    expect(assignmentsToSave(ready(), [])).toBeNull();
  });
});
