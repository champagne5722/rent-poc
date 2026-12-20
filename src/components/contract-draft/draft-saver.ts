// 草稿的自動存檔（#949）：與畫面無關的存檔排程，所以能用假計時器測試。
// changed() 標記有改動並重新計時；flush() 立刻存完（離開欄位、離開頁面時用）。
// 存的時候又有改動，存完會接著存最新的；失敗時內容仍算沒存，狀態是錯誤，下一次 flush 會再試。

export type SaveState = { kind: 'idle' } | { kind: 'dirty' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

export interface DraftSaverOptions<T> {
  delayMs: number;
  save: (value: T) => Promise<{ ok: true } | { ok: false; message: string }>;
  onState: (state: SaveState) => void;
}

export interface DraftSaver<T> {
  /** 有改動：記下最新的內容並重新計時。 */
  changed: (value: T) => void;
  flush: () => Promise<void>;
  isDirty: () => boolean;
  isBusy: () => boolean;
}

export function createDraftSaver<T>({ delayMs, save, onState }: DraftSaverOptions<T>): DraftSaver<T> {
  let dirty = false;
  let latest: T | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const flush = (): Promise<void> => {
    clear();
    if (running) return running;
    if (!dirty) return Promise.resolve();
    const run = (async () => {
      while (dirty) {
        dirty = false;
        onState({ kind: 'saving' });
        let result: { ok: true } | { ok: false; message: string };
        try {
          result = await save(latest as T);
        } catch {
          result = { ok: false, message: '儲存失敗，請再試一次' };
        }
        if (!result.ok) {
          dirty = true;
          onState({ kind: 'error', message: result.message });
          return;
        }
        if (!dirty) onState({ kind: 'saved' });
      }
    })().finally(() => {
      running = null;
    });
    running = run;
    return run;
  };

  return {
    changed(value) {
      latest = value;
      dirty = true;
      onState({ kind: 'dirty' });
      clear();
      timer = setTimeout(() => void flush(), delayMs);
    },
    flush,
    isDirty: () => dirty,
    isBusy: () => running !== null,
  };
}
