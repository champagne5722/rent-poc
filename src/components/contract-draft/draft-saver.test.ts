// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDraftSaver, type SaveState } from './draft-saver';

// 草稿的自動存檔（#949）：改完停一下才存、離開欄位立刻存、存的當下又有改動要再存一次、失敗時內容不丟。

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(save: (value: number) => Promise<{ ok: true } | { ok: false; message: string }>) {
  const states: SaveState[] = [];
  const saver = createDraftSaver<number>({
    delayMs: 800,
    save,
    onState: (s) => states.push(s),
  });
  return { saver, states, set: (v: number) => saver.changed(v) };
}

describe('createDraftSaver', () => {
  it('改動後等 0.8 秒才存；連續改動只存最後一次', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true });
    const { set } = setup(save);
    set(1);
    await vi.advanceTimersByTimeAsync(500);
    set(2);
    await vi.advanceTimersByTimeAsync(799);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(2);
  });

  it('flush 立刻存，不等計時', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true });
    const { saver, set } = setup(save);
    set(5);
    await saver.flush();
    expect(save).toHaveBeenCalledWith(5);
    expect(saver.isDirty()).toBe(false);
  });

  it('沒有改動時 flush 不打 API', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true });
    const { saver } = setup(save);
    await saver.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it('存的時候又有改動：存完再存一次最新的', async () => {
    let release!: () => void;
    const save = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ ok: true }))))
      .mockResolvedValue({ ok: true });
    const { saver, set } = setup(save);
    set(1);
    const first = saver.flush();
    set(2);
    release();
    await first;
    expect(save.mock.calls.map((c) => c[0])).toEqual([1, 2]);
    expect(saver.isDirty()).toBe(false);
  });

  it('失敗：狀態是錯誤，內容仍算沒存，下次 flush 會再存', async () => {
    const save = vi.fn().mockResolvedValueOnce({ ok: false, message: '網路連線失敗' }).mockResolvedValue({ ok: true });
    const { saver, states, set } = setup(save);
    set(3);
    await saver.flush();
    expect(states.at(-1)).toEqual({ kind: 'error', message: '網路連線失敗' });
    expect(saver.isDirty()).toBe(true);
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toEqual({ kind: 'saved' });
  });

  it('狀態依序是還沒儲存、儲存中、已儲存', async () => {
    const { saver, states, set } = setup(vi.fn().mockResolvedValue({ ok: true }));
    set(1);
    await saver.flush();
    expect(states.map((s) => s.kind)).toEqual(['dirty', 'saving', 'saved']);
  });

  it('存檔丟出例外：當作失敗，內容仍算沒存，狀態不會停在儲存中', async () => {
    const { saver, states, set } = setup(vi.fn().mockRejectedValue(new Error('boom')));
    set(1);
    await saver.flush();
    expect(states.at(-1)).toEqual({ kind: 'error', message: '儲存失敗，請再試一次' });
    expect(saver.isDirty()).toBe(true);
  });
});
