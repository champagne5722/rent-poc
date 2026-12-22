import { assignmentsToSave } from '@/lib/contract-draft/practitioner-save';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';
import type { DraftReadback, PractitionersResult, Result } from './draft-api';

// 草稿的執業人員指派流程（#1282）：選人、存、讀回、失敗重試。和畫面無關，所以能單獨測試；做法和 draft-saver 相同。
// - 三項選完才存；沒選完算「還沒存好」，離開頁面與「可以送簽」都要看它。
// - 存好之後一定讀回候選清單與合約欄位（指派會改到合約欄位，資料庫因此清掉審閱期的交付日）；任何一邊讀不回來，
//   說明已存好、可以重新讀取，不重送。
// - 儲存中又選了別的：排在後面接著存；前一批的讀回標為過期（stale），畫面不用它蓋掉使用者剛選的。
// - 儲存失敗期間改選完整的新人選：自動送出最新的選擇，不沿用前一批的原因。
// - 選單在儲存中不停用（停用會讓鍵盤焦點掉出去），所以要能排隊。
// 兩個獨立的值：選擇的狀態（selection，使用者選的有沒有進資料庫）與讀回的狀態（readback，讀回有沒有成功）。
// 顯示的狀態由兩者推導，選擇優先：讀回期間改選，以最新的選擇為準，不被讀回的結果蓋掉。

export type AssignState =
  | { kind: 'idle' }
  | { kind: 'incomplete' }
  | { kind: 'saving' }
  | { kind: 'loading' }
  | { kind: 'saved' }
  | { kind: 'error'; message: string }
  | { kind: 'reread_failed'; message: string };

type Selection = { kind: 'none' } | { kind: 'incomplete' } | { kind: 'queued' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };
type Readback = 'ok' | 'loading' | 'failed';

/** 一次讀回的結果。讀不到的那一邊是 null。 */
export interface LoadOutcome {
  payload: PractitionerPayload | null;
  readback: DraftReadback | null;
  /** 讀不到候選清單時的原因。 */
  message: string | null;
  /** 讀回之後使用者又選了別的：畫面的選擇不要被這份讀回蓋掉。 */
  stale: boolean;
  /** 開始讀回時 `mark` 回傳的值。畫面用它判斷讀回期間有沒有發生別的事（例如記錄了交付日）。 */
  mark: unknown;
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
  /** 開始讀回的當下呼叫，回傳值原樣放進 LoadOutcome.mark。 */
  mark?: () => unknown;
}

const REREAD_FAILED = '執業人員已存好，但讀不到最新的內容。請重新讀取';

export interface PractitionerAssigner {
  /** 使用者改了選擇。回傳的 Promise 在這一批存完（或失敗）時結束。 */
  assign: (next: readonly PractitionerAssignmentInput[]) => Promise<void>;
  /** 失敗後重試：儲存失敗再送一次；已存好但重讀失敗只重新讀取。 */
  retry: () => Promise<void>;
  /** 第一次載入：不讀合約欄位，狀態不變。 */
  load: () => Promise<void>;
  /** 目前顯示的狀態（由選擇與讀回兩個值推導）。 */
  current: () => AssignState;
  /** 等儲存與讀回都完成。 */
  flush: () => Promise<void>;
  /** 有沒存好或沒讀回的東西：沒選完、儲存中、失敗、讀回中、重讀失敗。「可以送簽」要等它是 false。 */
  pending: () => boolean;
  /** 選擇還沒進資料庫：沒選完、儲存中、失敗。離開頁面前要看它（讀回失敗時資料已經存好，不算）。 */
  unsaved: () => boolean;
}

export function createPractitionerAssigner({ deps, getOptions, onState, onLoaded, mark }: AssignerOptions): PractitionerAssigner {
  let selection: Selection = { kind: 'none' };
  let readback: Readback = 'ok';
  let latest: readonly PractitionerAssignmentInput[] = [];
  let version = 0;
  let running: Promise<void> | null = null;
  let reloading: Promise<void> | null = null;
  let emitted = '';
  // 讀回的發出順序：只採用最新一次發出的，較早發出、較晚到的捨棄
  let loadSeq = 0;

  const derive = (): AssignState => {
    if (selection.kind === 'error') return selection;
    if (selection.kind === 'queued' || selection.kind === 'saving') return { kind: 'saving' };
    if (selection.kind === 'incomplete') return { kind: 'incomplete' };
    if (readback === 'loading') return { kind: 'loading' };
    if (readback === 'failed') return { kind: 'reread_failed', message: REREAD_FAILED };
    return selection.kind === 'saved' ? { kind: 'saved' } : { kind: 'idle' };
  };
  const emit = () => {
    const next = derive();
    const key = JSON.stringify(next);
    if (key === emitted) return;
    emitted = key;
    onState(next);
  };
  const options = (): SeatOptions => getOptions() ?? { available: false, reason: '' };
  const savable = (list: readonly PractitionerAssignmentInput[]) => assignmentsToSave(options(), list);

  /** 讀候選清單與合約欄位。回傳是否兩邊都讀到；這次讀回已被較新的取代時回 null（結果捨棄，由較新的決定狀態）。 */
  async function reload(sinceVersion: number, withReadback: boolean): Promise<boolean | null> {
    // 帶讀回的讀取才算「發出一次讀回」：第一次載入（不讀合約欄位）不取代進行中的讀回，免得讀回被丟掉、狀態卡在讀取中
    const seq = withReadback ? (loadSeq += 1) : loadSeq;
    const marked = mark?.();
    const [practitioners, back] = await Promise.all([deps.fetchPractitioners(), withReadback ? deps.fetchReadback() : Promise.resolve(undefined)]);
    if (seq !== loadSeq) return null;
    onLoaded({
      payload: practitioners.ok ? practitioners.payload : null,
      readback: back ?? null,
      message: practitioners.ok ? null : practitioners.message,
      stale: version !== sinceVersion,
      mark: marked,
    });
    return practitioners.ok && (!withReadback || back !== undefined);
  }

  async function loop(): Promise<void> {
    while (selection.kind === 'queued') {
      const toSave = savable(latest);
      if (!toSave) {
        selection = { kind: 'incomplete' };
        emit();
        return;
      }
      const sent = version;
      selection = { kind: 'saving' };
      emit();
      let result: Result;
      try {
        result = await deps.save(toSave);
      } catch {
        result = { ok: false, message: '儲存失敗，請再試一次' };
      }
      if (!result.ok) {
        // 儲存期間又改選的（queued 或 incomplete）以新的選擇為準，不留前一批的原因
        if (version === sent) selection = { kind: 'error', message: result.message };
        emit();
        if (version === sent) return;
        continue;
      }
      // 使用者在儲存期間改選了：選擇維持 queued 或 incomplete，不能標成已存
      if (version === sent) selection = { kind: 'saved' };
      readback = 'loading';
      emit();
      const ok = await reload(sent, true);
      if (ok !== null) readback = ok ? 'ok' : 'failed';
      emit();
    }
  }

  const run = (): Promise<void> => {
    if (!running) {
      running = loop().finally(() => {
        running = null;
        emit();
      });
    }
    return running;
  };

  async function rereadOnly(): Promise<void> {
    if (reloading) return reloading;
    readback = 'loading';
    emit();
    const since = version;
    reloading = (async () => {
      const ok = await reload(since, true);
      if (ok !== null) readback = ok ? 'ok' : 'failed';
    })().finally(() => {
      reloading = null;
      emit();
    });
    return reloading;
  }

  return {
    assign(next) {
      latest = next;
      version += 1;
      if (savable(next) === null) {
        selection = { kind: 'incomplete' };
        emit();
        return running ?? Promise.resolve();
      }
      selection = { kind: 'queued' };
      emit();
      return run();
    },
    async retry() {
      if (selection.kind === 'error') {
        selection = { kind: 'queued' };
        emit();
        await run();
        return;
      }
      if (readback === 'failed') await rereadOnly();
    },
    async load() {
      await reload(version, false);
    },
    current: derive,
    flush: async () => {
      await Promise.all([running, reloading]);
    },
    pending: () => derive().kind !== 'idle' && derive().kind !== 'saved',
    unsaved: () => selection.kind === 'incomplete' || selection.kind === 'queued' || selection.kind === 'saving' || selection.kind === 'error',
  };
}

/** 要離開頁面但指派還沒進資料庫時的提醒。依儲存完成後的最新狀態寫：儲存失敗要寫原因，不能寫成還沒選完。 */
export function leaveWarningText(state: AssignState): string {
  if (state.kind === 'error') return `執業人員還沒存下來（${state.message}）。現在離開，這次的選擇不會保留。要離開請再按一次。`;
  return '執業人員還沒選完，現在離開，這次的選擇不會保留。要離開請再按一次。';
}
