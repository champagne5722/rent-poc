// 申請連結與代填確認連結的「複製給〈屋主〉的〈連結〉」做法（#980）。
// 規則：畫面不顯示網址。按鈕與回饋都寫明是哪一位屋主的連結。
// 連結的明碼只在建立或重新產生的回應出現一次，呼叫端放在記憶體，這裡只負責複製與寫回饋文字。
// 結果刻意不帶網址：呼叫端無從把網址顯示出來。

/** 沒有屋主姓名時（一般申請由屋主自己填，建立時還不知道姓名）用的稱呼。 */
export const DEFAULT_OWNER_LABEL = '屋主';

export const REQUEST_LINK_TEXT = {
  button: (owner: string, linkLabel: string) => `複製給${owner}的${linkLabel}`,
  copied: (owner: string, linkLabel: string) => `已複製${owner}的${linkLabel}`,
  copyFailed: (owner: string, linkLabel: string) =>
    `無法複製${owner}的${linkLabel}。請允許這個網站使用剪貼簿後再按一次，或改用其他瀏覽器。`,
} as const;

export interface RequestLinkClipboard {
  writeText: (text: string) => Promise<void>;
}

export type RequestLinkOutcome = { ok: true; message: string } | { ok: false; message: string };

/** 依目前瀏覽器的能力建立。每次點擊時才呼叫。 */
export function browserClipboard(): RequestLinkClipboard | undefined {
  const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  return clip && typeof clip.writeText === 'function' ? { writeText: (text) => clip.writeText(text) } : undefined;
}

export async function copyRequestLink(
  url: string,
  owner: string,
  linkLabel: string,
  clipboard: RequestLinkClipboard | undefined = browserClipboard(),
): Promise<RequestLinkOutcome> {
  try {
    if (!clipboard) throw new Error('clipboard unsupported');
    await clipboard.writeText(url);
    return { ok: true, message: REQUEST_LINK_TEXT.copied(owner, linkLabel) };
  } catch {
    return { ok: false, message: REQUEST_LINK_TEXT.copyFailed(owner, linkLabel) };
  }
}
