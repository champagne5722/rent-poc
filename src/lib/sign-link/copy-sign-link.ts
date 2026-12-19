// 「取得簽署連結」的共用做法（#979，見 GLOSSARY.md「簽署連結」）。
// 規則：畫面不顯示網址。按下按鈕後現查連結、複製到剪貼簿，回饋寫明是哪一位的連結。
// 不依賴 antd 與 React：antd 舊元件（點交證明）與新版文件頁（#944）共用這一份，兩處的文字與行為一致。

export const SIGN_LINK_TEXT = {
  button: (name: string) => `取得${name}的簽署連結`,
  /** 還不知道簽署人姓名時的按鈕文字 */
  buttonFallback: '取得簽署連結',
  copied: (name: string) => `已複製${name}的簽署連結`,
  copyFailedTitle: '無法複製簽署連結',
  retry: '再試一次',
  resendHint: '也可以改按「重寄簽署通知」，請簽署服務商再寄一封通知給簽署人。',
  fallbackReason: '簽署服務暫時無法回應',
  fetchFailed: (reason: string) => `取得簽署連結失敗：${reason || SIGN_LINK_TEXT.fallbackReason}。請稍後再按一次。`,
  copyBlocked: (reason: string) => `無法複製簽署連結：${reason}。`,
  reasonDenied: '瀏覽器不允許寫入剪貼簿',
  reasonUnsupported: '這個瀏覽器不支援複製到剪貼簿',
  reasonUnknown: '複製時發生錯誤',
} as const;

export type SignLinkFetch = () => Promise<{ ok: true; data: { name: string; signLink: string } } | { ok: false; message: string }>;

/** 結果刻意不帶網址：呼叫端無從把網址顯示出來。 */
export type SignLinkOutcome =
  | { kind: 'copied'; name: string; message: string }
  | { kind: 'fetch_failed'; message: string }
  | { kind: 'copy_blocked'; name: string; message: string };

export const browserWriteText = async (text: string): Promise<void> => {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('unsupported');
  await navigator.clipboard.writeText(text);
};

/** 現查連結並複製。「再試一次」就是再呼叫一次：每次都重新現查（連結有時效）。 */
export async function copySignLink(fetchLink: SignLinkFetch, writeText: (text: string) => Promise<void> = browserWriteText): Promise<SignLinkOutcome> {
  const result = await fetchLink();
  if (!result.ok) return { kind: 'fetch_failed', message: SIGN_LINK_TEXT.fetchFailed(result.message) };
  const { name, signLink } = result.data;
  try {
    await writeText(signLink);
  } catch (e) {
    const reason =
      e instanceof Error && e.message === 'unsupported' ? SIGN_LINK_TEXT.reasonUnsupported : e instanceof Error && e.name === 'NotAllowedError' ? SIGN_LINK_TEXT.reasonDenied : SIGN_LINK_TEXT.reasonUnknown;
    return { kind: 'copy_blocked', name, message: SIGN_LINK_TEXT.copyBlocked(reason) };
  }
  return { kind: 'copied', name, message: SIGN_LINK_TEXT.copied(name) };
}
