// 「取得簽署連結」的共用做法（#979，見 GLOSSARY.md「簽署連結」）。
// 規則：畫面不顯示網址。按下按鈕後現查連結、複製到剪貼簿，回饋寫明是哪一位的連結。
// 不依賴 antd 與 React：antd 舊元件（點交證明）與新版文件頁（#944）共用這一份，兩處的文字與行為一致。
//
// Safari 只在點擊的同一個同步動作裡才允許寫剪貼簿，「先 await 查連結、再 writeText」會被擋。
// 所以 copySignLink 必須在點擊當下同步呼叫，並走 ClipboardItem：把「查連結的 Promise」交給剪貼簿，由瀏覽器等它完成。
// 不支援 ClipboardItem 的瀏覽器才退回 writeText（查完再寫）。

export type CopyBlockedCause = 'denied' | 'unsupported' | 'unknown';

export const SIGN_LINK_TEXT = {
  button: (name: string) => `取得${name}的簽署連結`,
  /** 還不知道簽署人姓名時的按鈕文字 */
  buttonFallback: '取得簽署連結',
  copied: (name: string) => `已複製${name}的簽署連結`,
  copyFailedTitle: (name: string) => `無法複製${name}的簽署連結`,
  retry: '再試一次',
  resendHint: '也可以改按「重寄簽署通知」，請簽署服務商再寄一封通知給簽署人。',
  fallbackReason: '簽署服務暫時無法回應',
  fetchFailed: (reason: string) => `取得簽署連結失敗：${reason || SIGN_LINK_TEXT.fallbackReason}。請稍後再按一次。`,
  /** 原因加具體的下一步，不重複標題。 */
  copyBlocked: {
    denied: '瀏覽器不允許寫入剪貼簿。請允許這個網站使用剪貼簿，再按「再試一次」。',
    unsupported: '這個瀏覽器不支援複製到剪貼簿。請改用其他瀏覽器。',
    unknown: '複製時發生未知的錯誤。請允許這個網站使用剪貼簿，再按「再試一次」；仍然失敗時請改用其他瀏覽器。',
  } satisfies Record<CopyBlockedCause, string>,
} as const;

export type SignLinkFetch = () => Promise<{ ok: true; data: { name: string; signLink: string } } | { ok: false; message: string }>;

/** 結果刻意不帶網址：呼叫端無從把網址顯示出來。 */
export type SignLinkOutcome =
  | { kind: 'copied'; name: string; message: string }
  | { kind: 'fetch_failed'; message: string }
  | { kind: 'copy_blocked'; name: string; cause: CopyBlockedCause; title: string; message: string };

export interface SignLinkClipboard {
  /** 在點擊當下同步呼叫，由瀏覽器等文字的 Promise 完成再寫入。沒有時退回 writeText。 */
  writeLazy?: (text: Promise<string>) => Promise<void>;
  writeText: (text: string) => Promise<void>;
  /** 這個瀏覽器完全不能寫剪貼簿。呼叫端有代價的動作（例如取得連結會讓先前的連結作廢）要在動作之前檢查。 */
  unsupported?: boolean;
}

export class ClipboardUnsupportedError extends Error {
  constructor() {
    super('clipboard unsupported');
    this.name = 'ClipboardUnsupportedError';
  }
}

class LookupFailedError extends Error {}

/** 依目前瀏覽器的能力建立。每次點擊時才呼叫，不在載入模組時判斷。 */
export function createBrowserClipboard(): SignLinkClipboard {
  const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  const canLazy = !!clip && typeof clip.write === 'function' && typeof ClipboardItem !== 'undefined';
  return {
    unsupported: !canLazy && (!clip || typeof clip.writeText !== 'function'),
    writeLazy: canLazy
      ? (text) => clip.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })])
      : undefined,
    writeText: async (text) => {
      if (!clip || typeof clip.writeText !== 'function') throw new ClipboardUnsupportedError();
      await clip.writeText(text);
    },
  };
}

export function causeOf(e: unknown): CopyBlockedCause {
  if (e instanceof ClipboardUnsupportedError) return 'unsupported';
  if (e instanceof Error && e.name === 'NotAllowedError') return 'denied';
  return 'unknown';
}

/** 查詢的結果。F 是失敗時多帶的欄位（例如結果是否不明）。 */
export type Lookup<D, F extends object = object> = { ok: true; data: D } | ({ ok: false; message: string } & F);

export type LookedUpCopy<D, F extends object = object> = { kind: 'copied'; data: D } | { kind: 'lookup_failed'; failure: { message: string } & F } | { kind: 'blocked'; cause: unknown; data: D };

/**
 * 「現查再複製」的共用流程（簽署連結與轉租同意確認書的連結共用）。必須在點擊事件裡同步呼叫（呼叫前不得有 await）。
 * 優先走 ClipboardItem：點擊當下就把「查詢結果的 Promise」交給剪貼簿，由瀏覽器等它；沒有時才查完再 writeText。
 * `onFound` 在查到結果時呼叫（即使之後複製失敗也會呼叫），讓呼叫端留下查到的資料。
 */
export async function copyLookedUp<D, F extends object = object>(
  clipboard: SignLinkClipboard,
  fetchData: () => Promise<Lookup<D, F>>,
  textOf: (data: D) => string,
  onFound?: (data: D) => void,
  /** 查詢本身丟出例外時的失敗內容。 */
  thrown: { message: string } & F = { message: '' } as { message: string } & F,
): Promise<LookedUpCopy<D, F>> {
  const lookup = Promise.resolve()
    .then(fetchData)
    .catch((): Lookup<D, F> => ({ ok: false, ...thrown }) as Lookup<D, F>);
  const text = lookup.then((r) => {
    if (!r.ok) throw new LookupFailedError();
    onFound?.(r.data);
    return textOf(r.data);
  });
  text.catch(() => undefined);

  let blocked: unknown = null;
  let failed = false;
  try {
    if (clipboard.writeLazy) await clipboard.writeLazy(text);
    else await clipboard.writeText(await text);
  } catch (e) {
    failed = true;
    blocked = e;
  }
  const r = await lookup;
  if (!r.ok) return { kind: 'lookup_failed', failure: r };
  return failed ? { kind: 'blocked', cause: blocked, data: r.data } : { kind: 'copied', data: r.data };
}

/**
 * 現查連結並複製。必須在點擊事件裡同步呼叫（呼叫前不得有 await）。
 * 「再試一次」就是再呼叫一次：每次都重新現查（連結有時效）。
 */
export async function copySignLink(fetchLink: SignLinkFetch, clipboard: SignLinkClipboard = createBrowserClipboard()): Promise<SignLinkOutcome> {
  const result = await copyLookedUp<{ name: string; signLink: string }>(clipboard, fetchLink, (data) => data.signLink);
  if (result.kind === 'lookup_failed') return { kind: 'fetch_failed', message: SIGN_LINK_TEXT.fetchFailed(result.failure.message) };
  const { name } = result.data;
  if (result.kind === 'blocked') {
    const cause = causeOf(result.cause);
    return { kind: 'copy_blocked', name, cause, title: SIGN_LINK_TEXT.copyFailedTitle(name), message: SIGN_LINK_TEXT.copyBlocked[cause] };
  }
  return { kind: 'copied', name, message: SIGN_LINK_TEXT.copied(name) };
}
