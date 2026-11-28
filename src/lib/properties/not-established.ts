import { jsonError } from '../http';
import { PROPERTY_NOT_ESTABLISHED_CODE, PROPERTY_NOT_ESTABLISHED_MESSAGE } from '../ownership/gate';

/**
 * 物件還沒成立（或呼叫者自己的所有權節點不是已核對），新增分租單位、設備與照片被擋下（MIL-222）。
 * 狀態碼 409，錯誤碼 property_not_established，文字固定。回應只取決於呼叫者自己的資料，
 * 別人有沒有登錄過同一個建號不影響它。所有擋下這類寫入的 route 都從這裡出。
 */
export const propertyNotEstablished = () => jsonError(409, PROPERTY_NOT_ESTABLISHED_MESSAGE, PROPERTY_NOT_ESTABLISHED_CODE);
