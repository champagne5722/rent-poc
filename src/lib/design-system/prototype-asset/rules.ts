import { AssetRules as rules } from './asset-rules.mjs';

// 規則模組是純 JavaScript，沒有型別；在這一處放寬，其他檔都從這裡取用。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const AssetRules: any = rules;
