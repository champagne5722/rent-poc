import { jsonError } from '../http';

/** 業者因為申請而看得到的物件是唯讀的（MIL-210 後半）。409，錯誤碼 property_read_only，文字固定，不提屋主與申請。 */
export const PROPERTY_READ_ONLY_CODE = 'property_read_only' as const;
export const PROPERTY_READ_ONLY_MESSAGE = '這個物件來自屋主的申請，不能修改';
export const propertyReadOnly = () => jsonError(409, PROPERTY_READ_ONLY_MESSAGE, PROPERTY_READ_ONLY_CODE);
