// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOption, SeatOptions } from '@/lib/practitioner-assignment/service';
import type { DraftReadback } from './draft-api';
import { createPractitionerAssigner, type AssignState, type LoadOutcome } from './practitioner-assigner';

// 草稿的執業人員指派流程（#1282）：選人、存、讀回、失敗重試。四種需要執業人員簽章的業務各一組席位。

const seat = (ruleId: string, partyRole: SeatOption['partyRole'] = 'party_b'): SeatOption => ({ ruleId, label: ruleId, partyRole, licenseKind: 'management', entities: [] });
const OPTIONS: Record<string, SeatOptions> = {
  sublease: { available: true, registryKind: 'live', seats: [seat('sub', 'party_a')] },
  master_lease: { available: true, registryKind: 'live', seats: [seat('ml')] },
  management: { available: true, registryKind: 'live', seats: [seat('mg')] },
  letting_mandate: { available: true, registryKind: 'live', seats: [seat('lm')] },
};
const full = (slot: string, over: Partial<PractitionerAssignmentInput> = {}): PractitionerAssignmentInput => ({ slot, entityId: 'E1', practitionerId: 'P1', partySignerId: 'S1', ...over });
const payloadOf = (options: SeatOptions, assignments: PractitionerAssignmentInput[] = []): PractitionerPayload => ({ options, assignments, printed: {}, evaluation: { ok: true, reasons: [], notices: [], merges: [] } });
const readback = (over: Partial<DraftReadback> = {}): DraftReadback => ({ reviewDeliveredOn: null, tenantEmail: undefined, fields: {}, ...over });

function setup(type: keyof typeof OPTIONS, deps: Partial<Parameters<typeof createPractitionerAssigner>[0]['deps']> = {}) {
  const options = OPTIONS[type];
  const states: AssignState[] = [];
  const loads: LoadOutcome[] = [];
  const save = vi.fn().mockResolvedValue({ ok: true });
  const fetchPractitioners = vi.fn().mockImplementation(async () => ({ ok: true, payload: payloadOf(options) }));
  const fetchReadback = vi.fn().mockResolvedValue(readback());
  const assigner = createPractitionerAssigner({
    deps: { save, fetchPractitioners, fetchReadback, ...deps } as never,
    getOptions: () => options,
    onState: (s) => states.push(s),
    onLoaded: (o) => loads.push(o),
  });
  return { assigner, states, loads, save, fetchPractitioners, fetchReadback, last: () => states[states.length - 1] };
}

describe.each(Object.keys(OPTIONS))('%s：選完就存，存完讀回', (type) => {
  const slot = OPTIONS[type].available ? (OPTIONS[type] as { seats: SeatOption[] }).seats[0].ruleId : '';

  it('選完：存、讀回候選清單與合約，狀態走 saving 到 saved', async () => {
    const { assigner, states, loads, save, last } = setup(type);
    await assigner.assign([full(slot)]);
    expect(save).toHaveBeenCalledWith([full(slot)]);
    expect(states.map((s) => s.kind)).toEqual(['saving', 'saved']);
    expect(loads).toHaveLength(1);
    expect(loads[0]).toMatchObject({ stale: false, payload: expect.anything(), readback: expect.anything() });
    expect(last().kind).toBe('saved');
    expect(assigner.pending()).toBe(false);
  });

  it('還沒選完：不存，狀態是 incomplete，算還沒存好', async () => {
    const { assigner, save, last } = setup(type);
    await assigner.assign([full(slot, { practitionerId: '' })]);
    expect(save).not.toHaveBeenCalled();
    expect(last().kind).toBe('incomplete');
    expect(assigner.pending()).toBe(true);
  });
});

describe('失敗與重試', () => {
  it('儲存失敗：狀態是 error 並帶原因，不讀回；重試會再送同一批，成功後恢復', async () => {
    const { assigner, save, fetchPractitioners, last } = setup('sublease');
    save.mockResolvedValueOnce({ ok: false, message: '所選的執業人員不在這個席位的候選清單內' });
    await assigner.assign([full('sub')]);
    expect(last()).toEqual({ kind: 'error', message: '所選的執業人員不在這個席位的候選清單內' });
    expect(fetchPractitioners).not.toHaveBeenCalled();
    expect(assigner.pending()).toBe(true);
    await assigner.retry();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith([full('sub')]);
    expect(last().kind).toBe('saved');
    expect(assigner.pending()).toBe(false);
  });

  it('存好了但重讀失敗：狀態是 reread_failed（說已存好），不重送；重新讀取成功後恢復', async () => {
    const { assigner, save, fetchPractitioners, loads, last } = setup('master_lease');
    fetchPractitioners.mockResolvedValueOnce({ ok: false, message: '讀不到執業人員的候選清單' });
    await assigner.assign([full('ml')]);
    expect(last().kind).toBe('reread_failed');
    expect((last() as { message: string }).message).toContain('已存好');
    expect(loads[0].payload).toBeNull();
    expect(assigner.pending()).toBe(true);
    await assigner.retry();
    expect(save).toHaveBeenCalledTimes(1);
    expect(last().kind).toBe('saved');
    expect(loads[1].payload).not.toBeNull();
  });

  it('合約欄位讀不回來也算重讀失敗，但候選清單照用', async () => {
    const { assigner, loads, last } = setup('management', { fetchReadback: vi.fn().mockResolvedValue(undefined) });
    await assigner.assign([full('mg')]);
    expect(last().kind).toBe('reread_failed');
    expect(loads[0].payload).not.toBeNull();
    expect(loads[0].readback).toBeNull();
  });
});

describe('讀回交付日（#1282）', () => {
  it('指派改到合約欄位，資料庫清掉交付日：讀回的 null 交給畫面，畫面才能重填同一天', async () => {
    const { assigner, loads } = setup('letting_mandate', { fetchReadback: vi.fn().mockResolvedValue(readback({ reviewDeliveredOn: null })) });
    await assigner.assign([full('lm')]);
    expect(loads[0].readback?.reviewDeliveredOn).toBeNull();
  });
});

describe('儲存中又選了別的', () => {
  it('第二次選擇排在後面，存完第一批接著存最新的；第一批的讀回標為過期，不蓋掉畫面上的選擇', async () => {
    let release: (v: { ok: true }) => void = () => undefined;
    const { assigner, save, loads, last } = setup('sublease');
    save.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const first = assigner.assign([full('sub')]);
    const second = assigner.assign([full('sub', { practitionerId: 'P2' })]);
    release({ ok: true });
    await Promise.all([first, second]);
    expect(save.mock.calls.map((c) => c[0][0].practitionerId)).toEqual(['P1', 'P2']);
    expect(loads.map((l) => l.stale)).toEqual([true, false]);
    expect(last().kind).toBe('saved');
  });

  it('儲存中改成沒選完：存完後狀態是 incomplete，不顯示已儲存', async () => {
    let release: (v: { ok: true }) => void = () => undefined;
    const { assigner, save, last } = setup('sublease');
    save.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const first = assigner.assign([full('sub')]);
    const second = assigner.assign([full('sub', { entityId: 'E2', practitionerId: '', partySignerId: null })]);
    release({ ok: true });
    await Promise.all([first, second]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(last().kind).toBe('incomplete');
  });

  it('flush 等儲存完成', async () => {
    let release: (v: { ok: true }) => void = () => undefined;
    const { assigner, save, last } = setup('sublease');
    save.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    void assigner.assign([full('sub')]);
    expect(assigner.pending()).toBe(true);
    const done = assigner.flush();
    release({ ok: true });
    await done;
    expect(last().kind).toBe('saved');
  });
});

describe('離開頁面前看 unsaved', () => {
  it('沒選完、儲存中、失敗都算沒存；存好與重讀失敗（資料已存好）不算', async () => {
    const { assigner, save, fetchPractitioners } = setup('sublease');
    await assigner.assign([full('sub', { practitionerId: '' })]);
    expect(assigner.unsaved()).toBe(true);
    save.mockResolvedValueOnce({ ok: false, message: 'x' });
    await assigner.assign([full('sub')]);
    expect(assigner.unsaved()).toBe(true);
    fetchPractitioners.mockResolvedValueOnce({ ok: false, message: 'y' });
    await assigner.retry();
    expect(assigner.pending()).toBe(true);
    expect(assigner.unsaved()).toBe(false);
    await assigner.retry();
    expect(assigner.unsaved()).toBe(false);
    expect(assigner.pending()).toBe(false);
  });
});

describe('第一次載入', () => {
  it('成功：交給畫面，狀態維持 idle，不讀合約欄位', async () => {
    const { assigner, loads, fetchReadback, last, states } = setup('sublease');
    await assigner.load();
    expect(loads[0]).toMatchObject({ payload: expect.anything(), readback: null, message: null });
    expect(fetchReadback).not.toHaveBeenCalled();
    expect(states).toEqual([]);
    expect(last()).toBeUndefined();
  });

  it('失敗：交給畫面原因，狀態維持 idle（沒有東西沒存），可以再載入', async () => {
    const { assigner, loads, fetchPractitioners } = setup('sublease');
    fetchPractitioners.mockResolvedValueOnce({ ok: false, message: '網路連線失敗，讀不到執業人員的候選清單' });
    await assigner.load();
    expect(loads[0]).toMatchObject({ payload: null, message: '網路連線失敗，讀不到執業人員的候選清單' });
    expect(assigner.pending()).toBe(false);
    await assigner.load();
    expect(loads[1].payload).not.toBeNull();
  });
});
