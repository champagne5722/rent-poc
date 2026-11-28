import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// 守住 `SIGNER_ROLE_LABELS` 的呼叫端（MIL-204）。
// 它把簽署角色印成「甲方」「乙方」，與合約類型無關。合約文件與簽署欄必須用法定稱謂，
// 從 labels 的 `signerRoleTitle(role, contractType)` 取。
//
// 下面的清單是還沒改的呼叫端。資料段已確認文件（PDF）與簽署欄不在清單內。
// 清單裡的檔案是進度文字、通知、事件備註與畫面元件。畫面段與之後的進度文字票逐一改掉並從清單移除。
// 新增呼叫端會讓測試失敗。清單裡的檔案不再使用時也會失敗，逼清單跟著縮小。

const SRC = join(__dirname, '..');

/** 畫面元件的呼叫端。屬畫面段（MIL-204 第二段），改用 `signerRoleTitle`。 */
const SCREEN_CALLERS = [
  'components/ContractWizard.tsx',
  'components/PractitionerAssignmentPanel.tsx',
  'components/SignatureFieldEditor.tsx',
];

/** 進度文字、通知與事件備註。主控決定不改（B1）：已寫入資料庫的備註改了新舊不一致，另開票處理。 */
const PROGRESS_TEXT_CALLERS = [
  'lib/contract-detail.ts',
  'lib/contract-next-step.ts',
  'lib/contract-signing.ts',
  'lib/contract-wizard.ts',
  'lib/practitioner-assignment/service.ts',
  // 席位簡稱：簽署區域標示與進度點共用，畫面段改簽署區域時一併處理
  'lib/signature-routing/seats.ts',
  'lib/send-preconditions/check.ts',
  'lib/send-preconditions/status-annex.ts',
  'lib/signature-records/view.ts',
  'lib/signing-steps.ts',
  'lib/signing.ts',
  'lib/transitions.ts',
];

/** 文件與資料層裡仍引用的地方。只取 `practitioner`（執業人員），不印當事人稱謂。 */
const PRACTITIONER_ONLY_CALLERS = ['lib/pdf-lease-family.ts', 'lib/pdf.ts'];

/** 定義處與用來組事件角色標籤的展開。 */
const DEFINITION_CALLERS = ['lib/types.ts'];

const ALLOWED = [...SCREEN_CALLERS, ...PROGRESS_TEXT_CALLERS, ...PRACTITIONER_ONLY_CALLERS, ...DEFINITION_CALLERS].sort();

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

function usersOfSignerRoleLabels(): string[] {
  return sourceFiles(SRC)
    .filter((path) => /\bSIGNER_ROLE_LABELS\b/.test(readFileSync(path, 'utf8')))
    .map((path) => relative(SRC, path))
    .sort();
}

describe('SIGNER_ROLE_LABELS 的呼叫端清單（MIL-204）', () => {
  const actual = usersOfSignerRoleLabels();

  it('沒有清單以外的新呼叫端', () => {
    expect(actual.filter((file) => !ALLOWED.includes(file))).toEqual([]);
  });

  it('清單裡的檔案都還在使用它，不再使用的要從清單移除', () => {
    expect(ALLOWED.filter((file) => !actual.includes(file))).toEqual([]);
  });

  it('合約文件的產生程式不用它印當事人稱謂：只取執業人員', () => {
    for (const file of PRACTITIONER_ONLY_CALLERS) {
      const text = readFileSync(join(SRC, file), 'utf8');
      const uses = [...text.matchAll(/SIGNER_ROLE_LABELS(\.\w+|\[[^\]]*\])/g)].map((m) => m[1]);
      expect(uses.filter((use) => use !== '.practitioner'), file).toEqual([]);
    }
  });
});
