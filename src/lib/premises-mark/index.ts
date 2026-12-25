// 登記標示（#1480，規格 #1478，ADR-0120）。物件與租賃類契約都從這裡引用型別與規則。
export * from './types';
export { missingPremisesItems, PREMISES_MARK_ITEM_LABELS } from './missing';
export { hasAtMostTwoDecimals, overPreciseAreas, parsePremisesMark, PREMISES_MARK_LIMITS, type ParsePremisesMarkResult } from './parse';
