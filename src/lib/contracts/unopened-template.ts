// 還沒開放給新草稿的範本版本，在開發與測試環境的指定方式（#1492）。
//
// 用途：開發者要在新的簽約頁試住宅租賃 v7、包租 v6、轉租 v4 以上，而 NEW_DRAFT_VERSION_CAP（template-registry.ts）還沒打開。
// 做法：伺服器的環境變數 NEW_DRAFT_TEMPLATE_VERSIONS，例如 `lease:7,master_lease:6,sublease:5`。設定後，新建立的草稿綁指定的版本；已建立的草稿不變。
// 只在 NODE_ENV 是 development 或 test、而且不在 Cloud Run 時有效。示範站與正式環境的 NODE_ENV 是 production，設定了也無效。
// 沒有設定時無效。畫面、請求內容與回應都沒有這個選項。

import type { ContractType } from '../labels';
import { NEW_DRAFT_VERSION_CAP, TEMPLATES, templatesFor } from '../template-registry';
import type { ContractTemplate } from '../types';

type Env = { NODE_ENV?: string; K_SERVICE?: string; NEW_DRAFT_TEMPLATE_VERSIONS?: string };

/** 允許的環境逐一列出，不是「不是 production 就算」：沒設或不認得的 NODE_ENV 一律無效。Cloud Run 一定會注入 K_SERVICE。 */
const enabledIn = (env: Env): boolean => (env.NODE_ENV === 'development' || env.NODE_ENV === 'test') && !env.K_SERVICE;

const isContractType = (value: string): value is ContractType => Object.hasOwn(TEMPLATES, value);

function parse(setting: string): Map<ContractType, ContractTemplate> {
  const chosen = new Map<ContractType, ContractTemplate>();
  for (const entry of setting.split(',').map((part) => part.trim())) {
    const [, type = '', version = ''] = /^([a-z_]+):(\d+)$/.exec(entry) ?? [];
    const cap = isContractType(type) ? NEW_DRAFT_VERSION_CAP[type] : undefined;
    const template = isContractType(type) && cap !== undefined && Number(version) > cap ? templatesFor(type).find((t) => t.version === Number(version)) : undefined;
    if (!template || chosen.has(type as ContractType)) {
      throw new Error(`環境變數 NEW_DRAFT_TEMPLATE_VERSIONS 的「${entry}」有誤。寫法是「合約類型:版本」，多個用逗號分隔，例如 lease:7。只能寫已登錄、還沒開放給新草稿的版本，每個類型寫一次`);
    }
    chosen.set(type as ContractType, template);
  }
  return chosen;
}

/** 這個合約類型的新草稿要改綁的範本。沒有指定、或這個環境不能指定時回 null，新草稿照 currentTemplate。寫錯時拋出例外。 */
export function unopenedTemplateFor(contractType: ContractType, env: Env = process.env): ContractTemplate | null {
  const setting = env.NEW_DRAFT_TEMPLATE_VERSIONS?.trim();
  if (!setting || !enabledIn(env)) return null;
  return parse(setting).get(contractType) ?? null;
}
