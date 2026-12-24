import { jsonError } from '../http';

/**
 * 物件已成立，但呼叫者在這個物件上沒有已核對的所有權，不能改登記標示（#1480，規格 #1478 第 3 點）。
 * 狀態碼 409，錯誤碼 premises_mark_owner_only，文字固定。回應只取決於呼叫者自己的所有權節點，不因別的組織而不同。
 */
export const PREMISES_MARK_OWNER_ONLY_CODE = 'premises_mark_owner_only' as const;
export const PREMISES_MARK_OWNER_ONLY_MESSAGE = '只有所有權已核對的屋主能修改登記標示';
export const premisesMarkOwnerOnly = () => jsonError(409, PREMISES_MARK_OWNER_ONLY_MESSAGE, PREMISES_MARK_OWNER_ONLY_CODE);
