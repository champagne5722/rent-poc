// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOption, SeatOptions } from '@/lib/practitioner-assignment/service';
import type { DraftReadback } from './draft-api';
import { createPractitionerAssigner, leaveWarningText, type AssignState, type LoadOutcome } from './practitioner-assigner';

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
const readback = (over: Partial<DraftReadback> = {}): DraftReadback => ({ reviewDeliveredOn: null, changedAfterDeliveryOn: null, tenantEmail: undefined, fields: {}, ...over });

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
    expect(states.map((s) => s.kind)).toEqual(['saving', 'loading', 'saved']);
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

// 選擇的狀態與讀回的狀態是兩個獨立的值，顯示的狀態由兩者推導：讀回期間改選，以最新的選擇為準。
describe('讀回期間使用者改選', () => {
  const deferred = <T,>() => {
    let resolve: (v: T) => void = () => undefined;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };

  it('讀回期間改成沒選完：最後是 incomplete，不蓋成 saved；沒存的選擇 unsaved 為 true', async () => {
    const gate = deferred<{ ok: true; payload: PractitionerPayload }>();
    const { assigner, fetchPractitioners, loads, states, last } = setup('sublease');
    fetchPractitioners.mockImplementationOnce(() => gate.promise);
    const first = assigner.assign([full('sub')]);
    await new Promise((r) => setTimeout(r, 0));
    void assigner.assign([full('sub', { entityId: 'E2', practitionerId: '', partySignerId: null })]);
    gate.resolve({ ok: true, payload: payloadOf(OPTIONS.sublease) });
    await first;
    expect(last().kind).toBe('incomplete');
    expect(states.map((s) => s.kind)).not.toContain('saved');
    expect(assigner.unsaved()).toBe(true);
    expect(loads[0].stale).toBe(true);
  });

  it('讀回失敗之後改成沒選完：狀態是 incomplete，不停在 reread_failed，unsaved 為 true', async () => {
    const { assigner, fetchPractitioners, last } = setup('sublease');
    fetchPractitioners.mockResolvedValueOnce({ ok: false, message: 'x' });
    await assigner.assign([full('sub')]);
    expect(last().kind).toBe('reread_failed');
    expect(assigner.unsaved()).toBe(false);
    await assigner.assign([full('sub', { practitionerId: '' })]);
    expect(last().kind).toBe('incomplete');
    expect(assigner.unsaved()).toBe(true);
  });

  it('重新讀取期間改選：讀回標為過期，不蓋掉選擇；狀態以最新選擇為準', async () => {
    const gate = deferred<{ ok: true; payload: PractitionerPayload }>();
    const { assigner, fetchPractitioners, loads, last } = setup('sublease');
    fetchPractitioners.mockResolvedValueOnce({ ok: false, message: 'x' });
    await assigner.assign([full('sub')]);
    fetchPractitioners.mockImplementationOnce(() => gate.promise);
    const retry = assigner.retry();
    await new Promise((r) => setTimeout(r, 0));
    expect(last().kind).toBe('loading');
    void assigner.assign([full('sub', { practitionerId: '' })]);
    gate.resolve({ ok: true, payload: payloadOf(OPTIONS.sublease) });
    await retry;
    expect(loads[loads.length - 1].stale).toBe(true);
    expect(last().kind).toBe('incomplete');
  });

  it('重新讀取有讀取中的回饋', async () => {
    const { assigner, fetchPractitioners, states } = setup('sublease');
    fetchPractitioners.mockResolvedValueOnce({ ok: false, message: 'x' });
    await assigner.assign([full('sub')]);
    states.length = 0;
    await assigner.retry();
    expect(states.map((s) => s.kind)).toEqual(['loading', 'saved']);
  });

  it('讀回期間改選了完整的新選擇：接著存最新的，最後才是 saved', async () => {
    const gate = deferred<{ ok: true; payload: PractitionerPayload }>();
    const { assigner, fetchPractitioners, save, last } = setup('sublease');
    fetchPractitioners.mockImplementationOnce(() => gate.promise);
    const first = assigner.assign([full('sub')]);
    await new Promise((r) => setTimeout(r, 0));
    void assigner.assign([full('sub', { practitionerId: 'P2' })]);
    gate.resolve({ ok: true, payload: payloadOf(OPTIONS.sublease) });
    await first;
    expect(save.mock.calls.map((c) => c[0][0].practitionerId)).toEqual(['P1', 'P2']);
    expect(last().kind).toBe('saved');
  });
});

describe('儲存失敗期間改選', () => {
  it('改選完整的新人選：自動送出最新的選擇，成功後不再顯示前一批的原因', async () => {
    const { assigner, save, last, states } = setup('sublease');
    save.mockResolvedValueOnce({ ok: false, message: '前一批的原因' });
    await assigner.assign([full('sub')]);
    expect(last()).toEqual({ kind: 'error', message: '前一批的原因' });
    await assigner.assign([full('sub', { practitionerId: 'P2' })]);
    expect(save).toHaveBeenLastCalledWith([full('sub', { practitionerId: 'P2' })]);
    expect(last().kind).toBe('saved');
    expect(states.slice(states.findIndex((s) => s.kind === 'error') + 1).some((s) => s.kind === 'error')).toBe(false);
  });

  it('改選後又失敗：顯示這一批的原因', async () => {
    const { assigner, save, last } = setup('sublease');
    save.mockResolvedValueOnce({ ok: false, message: '第一批' }).mockResolvedValueOnce({ ok: false, message: '第二批' });
    await assigner.assign([full('sub')]);
    await assigner.assign([full('sub', { practitionerId: 'P2' })]);
    expect(last()).toEqual({ kind: 'error', message: '第二批' });
  });
});

describe('離開前的提醒（#1282）', () => {
  it('儲存失敗：寫原因，不寫成還沒選完', () => {
    const text = leaveWarningText({ kind: 'error', message: '網路連線失敗，執業人員的指派還沒有存下來' });
    expect(text).toContain('網路連線失敗');
    expect(text).not.toContain('還沒選完');
  });
  it('沒選完：寫還沒選完', () => {
    expect(leaveWarningText({ kind: 'incomplete' })).toContain('還沒選完');
  });
  it('儲存中按離開：等 flush 之後的最新狀態決定寫什麼', async () => {
    let release: (v: { ok: false; message: string }) => void = () => undefined;
    const { assigner, save } = setup('sublease');
    save.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    void assigner.assign([full('sub')]);
    expect(assigner.current().kind).toBe('saving');
    const done = assigner.flush();
    release({ ok: false, message: '所選的執業人員不在這個席位的候選清單內' });
    await done;
    expect(leaveWarningText(assigner.current())).toContain('所選的執業人員不在這個席位的候選清單內');
  });
});

describe('讀回的標記', () => {
  it('開始讀回時取的標記原樣交給畫面，畫面用它判斷讀回期間有沒有記錄新的交付日', async () => {
    let revision = 1;
    const states: AssignState[] = [];
    const loads: LoadOutcome[] = [];
    const fetchPractitioners = vi.fn().mockImplementation(async () => {
      revision = 2;
      return { ok: true, payload: payloadOf(OPTIONS.sublease) };
    });
    const assigner = createPractitionerAssigner({
      deps: { save: vi.fn().mockResolvedValue({ ok: true }), fetchPractitioners, fetchReadback: vi.fn().mockResolvedValue(readback()) } as never,
      getOptions: () => OPTIONS.sublease,
      onState: (s) => states.push(s),
      onLoaded: (o) => loads.push(o),
      mark: () => revision,
    });
    await assigner.assign([full('sub')]);
    expect(loads[0].mark).toBe(1);
    expect(revision).toBe(2);
  });
});

// 讀回並行時只採用最新一次發出的（#1282）：較早發出、較晚到的捨棄，不蓋掉較新的結果。
describe('讀回並行：只採用最新一次', () => {
  const deferred = <T,>() => {
    let resolve: (v: T) => void = () => undefined;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  const ready = (assignments: PractitionerAssignmentInput[]) => ({ ok: true as const, payload: payloadOf(OPTIONS.sublease, assignments) });

  it('重新讀取與存檔後的讀回並行：較早發出的重新讀取較晚到，捨棄；狀態由較新的讀回決定', async () => {
    const slow = deferred<ReturnType<typeof ready>>();
    const { assigner, fetchPractitioners, loads, last } = setup('sublease');
    fetchPractitioners.mockResolvedValueOnce({ ok: false, message: 'x' });
    await assigner.assign([full('sub')]);
    expect(last().kind).toBe('reread_failed');
    fetchPractitioners.mockImplementationOnce(() => slow.promise);
    const reread = assigner.retry();
    await new Promise((r) => setTimeout(r, 0));
    await assigner.assign([full('sub', { practitionerId: 'P2' })]);
    slow.resolve(ready([full('sub')]));
    await reread;
    expect(loads.filter((l) => l.payload).map((l) => l.payload?.assignments.length)).toEqual([0]);
    expect(last().kind).toBe('saved');
  });

  it('第一次載入較晚到：捨棄，不蓋掉存檔後的讀回', async () => {
    const slow = deferred<ReturnType<typeof ready>>();
    const { assigner, fetchPractitioners, loads } = setup('sublease');
    fetchPractitioners.mockImplementationOnce(() => slow.promise);
    const load = assigner.load();
    await assigner.assign([full('sub')]);
    slow.resolve(ready([]));
    await load;
    expect(loads).toHaveLength(1);
    expect(loads[0].readback).not.toBeNull();
  });
});

describe('第一次載入不影響進行中的讀回', () => {
  it('存檔後的讀回進行中又呼叫 load：讀回照常完成，狀態不卡在讀取中', async () => {
    let release: (v: { ok: true; payload: PractitionerPayload }) => void = () => undefined;
    const { assigner, fetchPractitioners, loads, last } = setup('sublease');
    fetchPractitioners.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const saving = assigner.assign([full('sub')]);
    await new Promise((r) => setTimeout(r, 0));
    await assigner.load();
    release({ ok: true, payload: payloadOf(OPTIONS.sublease) });
    await saving;
    expect(last().kind).toBe('saved');
    expect(assigner.pending()).toBe(false);
    expect(loads.some((l) => l.readback !== null)).toBe(true);
  });
});
