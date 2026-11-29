// 證明檔（PDF、JPEG、PNG，5 MB 以內）的類型判斷與檔名處理。入帳確認與系統外結算紀錄共用（MIL-243）。
// 純函式，沒有 I/O。寫檔與讀檔用 FileStore，key 用 buildObjectKey。

/** 證明檔大小上限。 */
export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;

export const EVIDENCE_TYPES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
} as const;
export type EvidenceContentType = keyof typeof EVIDENCE_TYPES;

/** 看檔案開頭的位元組判斷類型，不信任瀏覽器回報的 Content-Type。不是允許的類型回 null。 */
export function sniffEvidenceType(bytes: Uint8Array): EvidenceContentType | null {
  const startsWith = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (startsWith(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  return null;
}

/** 顯示用的檔名：去掉路徑、控制字元，最長 200 字。去掉後是空的就用預設名稱。 */
export function safeEvidenceName(name: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex -- 要過濾的就是控制字元
  const base = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const cut = [...base].slice(0, 200).join('');
  return cut === '' ? fallback : cut;
}
