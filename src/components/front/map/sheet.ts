// 手機列表面板的三種高度（#822）：整張地圖、一半、整頁列表。純函式，拖動、按下與鍵盤共用。

export type SheetSize = 'map' | 'half' | 'list';

/** 由低到高。 */
const ORDER: readonly SheetSize[] = ['map', 'half', 'list'];

/** 收到底時留在畫面上的高度（px）。和 SearchResults 的 translate-y-[calc(100%-84px)] 相同。 */
export const SHEET_PEEK = 84;
/** 一半高度時，面板上緣離頂端的比例。和 SearchResults 的 translate-y-[47%] 相同。 */
export const SHEET_HALF = 0.47;

export const SHEET_LABEL: Record<SheetSize, string> = { map: '整張地圖', half: '一半高度', list: '整頁列表' };

/** 往上或往下一格，到底就不動。 */
export function stepSheet(size: SheetSize, direction: 'up' | 'down'): SheetSize {
  const i = ORDER.indexOf(size) + (direction === 'up' ? 1 : -1);
  return ORDER[Math.max(0, Math.min(ORDER.length - 1, i))];
}

/** 按下把手：往上一格，已經是整頁列表時回到整張地圖，所以三種高度都按得到。 */
export function tapSheet(size: SheetSize): SheetSize {
  return size === 'list' ? 'map' : stepSheet(size, 'up');
}

/** 面板上緣離頂端幾 px。height 是面板可以佔的全部高度。 */
export function sheetTop(size: SheetSize, height: number): number {
  return { list: 0, half: height * SHEET_HALF, map: height - SHEET_PEEK }[size];
}

/** 放開手指後停在哪一格：往拖動的方向找最近的一格。拖不到 24px 時當成沒有拖。 */
export function snapSheet(from: SheetSize, top: number, height: number): SheetSize {
  const moved = top - sheetTop(from, height);
  if (Math.abs(moved) < 24) return from;
  const start = ORDER.indexOf(from);
  const candidates = ORDER.filter((_, i) => (moved < 0 ? i > start : i < start));
  if (candidates.length === 0) return from;
  return candidates.reduce((best, s) => (Math.abs(sheetTop(s, height) - top) < Math.abs(sheetTop(best, height) - top) ? s : best));
}
