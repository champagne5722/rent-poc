// 存草稿不得換掉合約綁的範本（#1492、ADR-0005）。範本的代號與版本在建立草稿時定，之後只有伺服器端的流程能改。
// 草稿升到新版範本走 POST /api/contracts/[id]/template-upgrade（只有住宅租賃契約），不得把升版的結果當成存草稿送進來：
// 這裡會還原成舊版本，升版等於沒有發生（clause-library.ts 的 upgradedTemplateBinding 只算出新的綁定，不寫入）。
// 所有合約類型都適用。純函式，由 PUT /api/contracts/[id] 呼叫。

import type { ContractFields, TemplateBinding } from '../types';

const BINDING_KEYS = ['templateId', 'templateVersion'] as const;

/** 存草稿回應的 `template_binding_ignored`：請求帶的範本和現在綁的不同，沒有採用。 */
export interface TemplateBindingIgnored {
  code: 'template_binding_locked';
  message: string;
  /** 草稿現在綁的代號與版本。早期沒綁範本的草稿是 null。 */
  template_id: string | null;
  template_version: number | null;
}

export const TEMPLATE_BINDING_LOCKED_MESSAGE = '存草稿不能更換合約綁的範本，這次帶的範本代號與版本沒有採用。其他欄位已儲存';

/**
 * 把要存的欄位裡的範本代號與版本還原成草稿現在綁的（草稿沒有時拿掉那個鍵）。
 * `ignored` 只在請求帶了、而且和現在綁的不同時才有。
 */
export function keepBoundTemplate<F extends ContractFields>(stored: ContractFields, next: F, sent: Readonly<Record<string, unknown>>): { fields: F; ignored: TemplateBindingIgnored | null } {
  const bound = stored as TemplateBinding;
  const fields = { ...next } as F & Record<string, unknown>;
  for (const key of BINDING_KEYS) {
    if (bound[key] === undefined) delete fields[key];
    else (fields as Record<string, unknown>)[key] = bound[key];
  }
  const differs = BINDING_KEYS.some((key) => key in sent && sent[key] !== bound[key]);
  return {
    fields,
    ignored: differs
      ? { code: 'template_binding_locked', message: TEMPLATE_BINDING_LOCKED_MESSAGE, template_id: bound.templateId ?? null, template_version: bound.templateVersion ?? null }
      : null,
  };
}
