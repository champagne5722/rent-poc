import { assignmentsToSave } from '@/lib/contract-draft/practitioner-save';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';
import type { DraftReadback, PractitionersResult, Result } from './draft-api';

// 草稿的執業人員指派流程（#1282）：選人、存、讀回、失敗重試。和畫面無關，所以能單獨測試；做法和 draft-saver 相同。
// - 三項選完才存；沒選完的狀態是 incomplete，算「還沒存好」，離開頁面與「可以送簽」都要看它。
// - 存好之後一定讀回候選清單與合約欄位（指派會改到合約欄位，資料庫因此清掉審閱期的交付日）；任何一邊讀不回來，狀態是 reread_failed，
//   說明已存好、可以重新讀取，不重送。
// - 儲存中又選了別的：排在後面接著存；前一批的讀回標為過期（stale），畫面不用它蓋掉使用者剛選的。
// - 選單在儲存中不停用（停用會讓鍵盤焦點掉出去），所以要能排隊。

export type AssignState =
  | { kind: 'idle' }
  | { kind: 'incomplete' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'error'; message: string }
  | { kind: 'reread_failed'; message: string };

/** 一次讀回的結果。讀不到的那一邊是 null。 */
export interface LoadOutcome {
  payload: PractitionerPayload | null;
  readback: DraftReadback | null;
  /** 讀不到候選清單時的原因。 */
  message: string | null;
  /** 讀回之後使用者又選了別的：畫面的選擇不要被這份讀回蓋掉。 */
  stale: boolean;
}

export interface AssignerDeps {
  save: (assignments: readonly PractitionerAssignmentInput[]) => Promise<Result>;
  fetchPractitioners: () => Promise<PractitionersResult>;
  fetchReadback: () => Promise<DraftReadback | undefined>;
}

export interface AssignerOptions {
  deps: AssignerDeps;
  getOptions: () => SeatOptions | null;
  onState: (state: AssignState) => void;
  onLoaded: (outcome: LoadOutcome) => void;
}

const REREAD_FAILED = '執業人員已存好，但讀不到最新的內容。請重新讀取';

export interface PractitionerAssigner {
  /** 使用者改了選擇。回傳的 Promise 在這一批存完（或失敗）時結束。 */
  assign: (next: readonly PractitionerAssignmentInput[]) => Promise<void>;
  /** 失敗後重試：儲存失敗再送一次；已存好但重讀失敗只重新讀取。 */
  retry: () => Promise<void>;
  /** 第一次載入：不讀合約欄位，狀態不變。 */
  load: () => Promise<void>;
  flush: () => Promise<void>;
  /** 有沒存好的東西：沒選完、儲存中、失敗、重讀失敗。「可以送簽」要等它是 false。 */
  pending: () => boolean;
  /** 選擇還沒進資料庫：沒選完、儲存中、失敗。離開頁面前要看它（重讀失敗時資料已經存好，不算）。 */
  unsaved: () => boolean;
}

export function createPractitionerAssigner({ deps, getOptions, onState, onLoaded }: AssignerOptions): PractitionerAssigner {
  let state: AssignState = { kind: 'idle' };
  let latest: readonly PractitionerAssignmentInput[] = [];
  let version = 0;
  let unsaved = false;
  let incomplete = false;
  let running: Promise<void> | null = null;

  const set = (next: AssignState) => {
    state = next;
    onState(next);
  };

  /** 讀候選清單與合約欄位。回傳是否兩邊都讀到。 */
  async function reload(sinceVersion: number, withReadback: boolean): Promise<boolean> {
    const [practitioners, readback] = await Promise.all([deps.fetchPractitioners(), withReadback ? deps.fetchReadback() : Promise.resolve(undefined)]);
    onLoaded({
      payload: practitioners.ok ? practitioners.payload : null,
      readback: readback ?? null,
      message: practitioners.ok ? null : practitioners.message,
      stale: version !== sinceVersion,
    });
    return practitioners.ok && (!withReadback || readback !== undefined);
  }

  async function loop(): Promise<void> {
    while (unsaved) {
      const toSave = assignmentsToSave(getOptions() ?? { available: false, reason: '' }, latest);
      if (!toSave) {
        unsaved = false;
        break;
      }
      unsaved = false;
      const sent = version;
      set({ kind: 'saving' });
      let result: Result;
      try {
        result = await deps.save(toSave);
      } catch {
        result = { ok: false, message: '儲存失敗，請再試一次' };
      }
      if (!result.ok) {
        unsaved = true;
        set({ kind: 'error', message: result.message });
        return;
      }
      const ok = await reload(sent, true);
      if (!ok) {
        set({ kind: 'reread_failed', message: REREAD_FAILED });
        // 已存好；有更新的選擇時照樣接著存
        if (!unsaved) return;
      }
    }
    set(incomplete ? { kind: 'incomplete' } : state.kind === 'reread_failed' ? state : { kind: 'saved' });
  }

  const run = (): Promise<void> => {
    if (!running) {
      running = loop().finally(() => {
        running = null;
      });
    }
    return running;
  };

  return {
    assign(next) {
      latest = next;
      version += 1;
      incomplete = assignmentsToSave(getOptions() ?? { available: false, reason: '' }, next) === null;
      if (incomplete) {
        unsaved = false;
        if (!running) set({ kind: 'incomplete' });
        return running ?? Promise.resolve();
      }
      unsaved = true;
      return run();
    },
    async retry() {
      if (state.kind === 'reread_failed') {
        const ok = await reload(version, true);
        set(ok ? { kind: 'saved' } : { kind: 'reread_failed', message: REREAD_FAILED });
        return;
      }
      if (state.kind === 'error') {
        unsaved = true;
        await run();
      }
    },
    async load() {
      await reload(version, false);
    },
    flush: () => running ?? Promise.resolve(),
    unsaved: () => state.kind === 'incomplete' || state.kind === 'saving' || state.kind === 'error',
    pending: () => state.kind === 'incomplete' || state.kind === 'saving' || state.kind === 'error' || state.kind === 'reread_failed',
  };
}
