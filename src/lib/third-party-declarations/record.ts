import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';

// 記錄與檢查第三人資料的聲明（GitHub #464，migration 0120_titleholders_and_org_form）。登記第三人資料的後續票共用，示範資料也用，所以不放在測試工具裡。
// 兩個函式都在組織成員的脈絡內呼叫：記錄需要管理員或業務人員，檢查需要任一角色的成員。

/** 對象種類。#543 加入 signing_request（同意簽署要求）時，這裡與資料庫的列舉一起擴充。 */
export type DeclarationSubjectKind = 'titleholder' | 'legal_representation' | 'trust_party';

/** 依據種類：已取得本人或其法定代理人同意，或法定依據（必須附一句說明）。 */
export type DeclarationBasis = 'consent_obtained' | 'legal_basis';

export interface DeclarationInput {
  subjectKind: DeclarationSubjectKind;
  subjectId: string;
  basis: DeclarationBasis;
  /** 法定依據的說明。同意取得時必須是空。 */
  basisNote?: string | null;
}

export interface DeclarationResult {
  outcome: string;
  detail: string | null;
}

/** 預設值：所有權人，已取得同意。 */
export function defaultDeclaration(overrides: Partial<DeclarationInput> = {}): DeclarationInput {
  return { subjectKind: 'titleholder', subjectId: newUlid(), basis: 'consent_obtained', ...overrides };
}

/** 記錄聲明。回傳聲明編號與函式的回應（outcome 不是 recorded 時，編號沒有寫入）。 */
export async function recordDeclaration(
  tx: OrgTx,
  input: DeclarationInput = defaultDeclaration(),
  id: string = newUlid(),
): Promise<{ id: string } & DeclarationResult> {
  const { rows } = await tx.query<DeclarationResult>('SELECT * FROM registry.record_third_party_declaration($1, $2, $3, $4, $5)', [
    id,
    input.subjectKind,
    input.subjectId,
    input.basis,
    input.basisNote ?? null,
  ]);
  return { id, ...rows[0] };
}

/** 目前組織對這個對象有沒有聲明。登記無帳號的第三人之前必須呼叫。 */
export async function hasDeclaration(tx: OrgTx, subjectKind: string, subjectId: string): Promise<boolean> {
  const { rows } = await tx.query<{ r: boolean }>('SELECT registry.has_third_party_declaration($1, $2) AS r', [subjectKind, subjectId]);
  return rows[0].r;
}
