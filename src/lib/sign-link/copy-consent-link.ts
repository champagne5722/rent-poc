// 「取得轉租同意確認書的連結」的做法（#1051，ADR-0100）。規則同簽署連結（#979，copy-sign-link.ts）：
// 畫面不顯示網址；按下按鈕後取得連結、複製到剪貼簿，回饋寫明是哪一位的連結；Safari 只在點擊的同一個同步動作裡才允許寫剪貼簿。
//
// 和簽署連結不同的地方：簽署連結是現查，再查一次沒有代價；取得轉租同意確認書的連結會讓這位收件人先前的連結立刻失效，
// 而且新連結只在取得的那一次回應裡出現。所以複製失敗後的「再試一次」只複製已取得的同一個連結，不得再取得一次。
// 連結只放在 createConsentLinkCopy 的閉包裡，結果物件不帶網址，呼叫端無從把網址顯示出來。

import { SIGN_LINK_TEXT, causeOf, createBrowserClipboard, type CopyBlockedCause, type SignLinkClipboard } from './copy-sign-link';

export const CONSENT_LINK_TEXT = {
  button: (name: string) => `取得${name}的連結`,
  copied: (name: string) => `已複製${name}的連結`,
  copyFailedTitle: (name: string) => `無法複製${name}的連結`,
  retry: '再試一次',
  fallbackReason: '系統暫時無法回應',
  fetchFailed: (reason: string) => `取得連結失敗：${reason || CONSENT_LINK_TEXT.fallbackReason}。請稍後再按一次。`,
  /** 連結已取得，先前的連結已失效；關閉後取不回來。 */
  blockedNote: '連結已取得，先前的連結已失效。關閉這個視窗後無法再取得這個連結，要用時得重新取得。',
} as const;

export type ConsentLinkFetch = () => Promise<{ ok: true; data: { linkPath: string; expiresAt: string } } | { ok: false; message: string }>;

export type ConsentLinkOutcome =
  | { kind: 'copied'; message: string; expiresAt: string }
  | { kind: 'fetch_failed'; message: string }
  | { kind: 'copy_blocked'; cause: CopyBlockedCause; title: string; message: string; expiresAt: string };

export interface ConsentLinkCopy {
  /**
   * 必須在點擊事件裡同步呼叫（呼叫前不得有 await）。
   * 還沒取得連結：取得並複製。已取得連結（上一次複製被擋下）：只複製同一個連結，不再取得。
   */
  run: () => Promise<ConsentLinkOutcome>;
  /** 已取得連結（複製被擋下時為 true）。 */
  hasLink: () => boolean;
}

export function createConsentLinkCopy(options: { name: string; origin: string; fetchLink: ConsentLinkFetch; clipboard?: SignLinkClipboard }): ConsentLinkCopy {
  const { name, origin, fetchLink } = options;
  let link: string | null = null;
  let expiresAt = '';

  const copied = (): ConsentLinkOutcome => ({ kind: 'copied', message: CONSENT_LINK_TEXT.copied(name), expiresAt });
  const blocked = (e: unknown): ConsentLinkOutcome => {
    const cause = causeOf(e);
    return { kind: 'copy_blocked', cause, title: CONSENT_LINK_TEXT.copyFailedTitle(name), message: SIGN_LINK_TEXT.copyBlocked[cause], expiresAt };
  };

  async function run(): Promise<ConsentLinkOutcome> {
    // 每次點擊時才依瀏覽器的能力建立，不在載入模組時判斷
    const clipboard = options.clipboard ?? createBrowserClipboard();
    if (link !== null) {
      // 連結已在手上，同步寫入；不再取得
      try {
        await clipboard.writeText(link);
      } catch (e) {
        return blocked(e);
      }
      return copied();
    }

    const lookup = Promise.resolve()
      .then(fetchLink)
      .catch((): Awaited<ReturnType<ConsentLinkFetch>> => ({ ok: false, message: '' }));
    const text = lookup.then((r) => {
      if (!r.ok) throw new Error('lookup failed');
      link = `${origin}${r.data.linkPath}`;
      expiresAt = r.data.expiresAt;
      return link;
    });
    text.catch(() => undefined);

    try {
      if (clipboard.writeLazy) await clipboard.writeLazy(text);
      else await clipboard.writeText(await text);
    } catch (e) {
      const r = await lookup;
      if (!r.ok) return { kind: 'fetch_failed', message: CONSENT_LINK_TEXT.fetchFailed(r.message) };
      return blocked(e);
    }
    const r = await lookup;
    if (!r.ok) return { kind: 'fetch_failed', message: CONSENT_LINK_TEXT.fetchFailed(r.message) };
    return copied();
  }

  return { run, hasLink: () => link !== null };
}
