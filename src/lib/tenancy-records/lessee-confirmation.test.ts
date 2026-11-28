import { describe, expect, it } from 'vitest';
import { HANDOVER_RECORD_STATES } from './handover-record';
import { decideLesseeConfirmation, lesseeConfirmationProgress } from './lessee-confirmation';

describe('lesseeConfirmationProgress', () => {
  it.each([
    { name: '一位承租人尚未確認', required: ['a'], confirmed: [], complete: false, pending: ['a'], count: 0 },
    { name: '一位承租人已確認', required: ['a'], confirmed: ['a'], complete: true, pending: [], count: 1 },
    { name: '兩位承租人只有一位確認', required: ['a', 'b'], confirmed: ['a'], complete: false, pending: ['b'], count: 1 },
    { name: '兩位承租人都確認', required: ['a', 'b'], confirmed: ['b', 'a'], complete: true, pending: [], count: 2 },
    { name: '必須確認的人數是 0 時不算完成', required: [], confirmed: [], complete: false, pending: [], count: 0 },
    { name: '已離開案件的人的確認不計入', required: ['a'], confirmed: ['gone'], complete: false, pending: ['a'], count: 0 },
    { name: '重複的 ID 只算一次', required: ['a', 'a', 'b'], confirmed: ['a', 'a'], complete: false, pending: ['b'], count: 1 },
  ])('$name', ({ required, confirmed, complete, pending, count }) => {
    const progress = lesseeConfirmationProgress(required, confirmed);
    expect(progress.complete).toBe(complete);
    expect(progress.pendingPartyIds).toEqual(pending);
    expect(progress.confirmedCount).toBe(count);
  });
});

describe('decideLesseeConfirmation', () => {
  const base = { actorPartyId: 'a', requiredPartyIds: ['a', 'b'], confirmedPartyIds: [] as string[] };

  it('兩位承租人：第一位確認時還不算完成，狀態維持待承租人確認', () => {
    const decision = decideLesseeConfirmation({ ...base, state: 'pending_lessee_confirmation' });
    expect(decision).toMatchObject({ ok: true, alreadyConfirmed: false, state: 'pending_lessee_confirmation' });
    expect(decision.ok && decision.progress.pendingPartyIds).toEqual(['b']);
  });

  it('兩位承租人：第二位確認後才算完成', () => {
    const decision = decideLesseeConfirmation({
      ...base,
      state: 'pending_lessee_confirmation',
      actorPartyId: 'b',
      confirmedPartyIds: ['a'],
    });
    expect(decision).toMatchObject({ ok: true, alreadyConfirmed: false, state: 'confirmed' });
  });

  it('一位承租人：確認即完成', () => {
    const decision = decideLesseeConfirmation({ ...base, state: 'pending_lessee_confirmation', requiredPartyIds: ['a'] });
    expect(decision).toMatchObject({ ok: true, state: 'confirmed' });
  });

  it('已經確認的人再按一次：不新增確認，其他人已離開案件時可以完成', () => {
    const decision = decideLesseeConfirmation({
      ...base,
      state: 'pending_lessee_confirmation',
      requiredPartyIds: ['a'],
      confirmedPartyIds: ['a', 'gone'],
    });
    expect(decision).toMatchObject({ ok: true, alreadyConfirmed: true, state: 'confirmed' });
  });

  it('不是承租人：拒絕', () => {
    expect(decideLesseeConfirmation({ ...base, state: 'pending_lessee_confirmation', actorPartyId: 'x' })).toEqual({
      ok: false,
      reason: 'not_a_lessee',
    });
  });

  it.each(HANDOVER_RECORD_STATES.filter((s) => s !== 'pending_lessee_confirmation'))('紀錄在 %s：拒絕', (state) => {
    expect(decideLesseeConfirmation({ ...base, state })).toEqual({ ok: false, reason: 'invalid_transition' });
  });

  it('不改動輸入的陣列', () => {
    const required = ['a', 'b'];
    const confirmed = ['a'];
    decideLesseeConfirmation({ state: 'pending_lessee_confirmation', actorPartyId: 'b', requiredPartyIds: required, confirmedPartyIds: confirmed });
    expect(required).toEqual(['a', 'b']);
    expect(confirmed).toEqual(['a']);
  });
});
