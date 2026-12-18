import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';

// 測試用：用資料庫函式建立與讀寫所有權人（GitHub #463，migration 0120_titleholders_and_org_form）。後續票共用。
// 組織來源的所有權人走正式函式（registry.create_titleholder、registry.update_titleholder），在組織管理員的脈絡內呼叫。
// 謄本來源的所有權人沒有使用者入口，只能用管理者連線直接寫（seedTranscriptTitleholder），
// 之後的版本走核對函式專用的 registry.append_titleholder_version。

export type TitleholderKind = 'natural_person' | 'legal_entity' | 'other';

export interface TitleholderInput {
  kind: TitleholderKind;
  /** 自然人是遮罩姓名，法人與其他是完整名稱。 */
  name: string;
  /** 統一編號，8 碼數字。自然人必須是空。 */
  taxId?: string | null;
  /** 代表人的遮罩姓名。自然人必須是空。 */
  representativeMasked?: string | null;
  /** 組織自己的（own，預設）或外人（external，例如出租設備的公司）。外人不當動產的預設持有人（#855 丙段）。 */
  relation?: 'own' | 'external';
}

export interface TitleholderRow {
  titleholder_id: string;
  resolved_id: string;
  source: 'transcript' | 'organization';
  kind: TitleholderKind;
  name: string;
  tax_id: string | null;
  representative_masked: string | null;
  version_no: number;
}

export interface WriteResult {
  outcome: string;
  detail: string | null;
}

/** 預設值：一位自然人，遮罩姓名。 */
export const DEFAULT_NATURAL: TitleholderInput = { kind: 'natural_person', name: '王○明' };

/** 預設的法人：統一編號 8 碼，代表人遮罩姓名。 */
export const DEFAULT_LEGAL: TitleholderInput = {
  kind: 'legal_entity',
  name: '甲乙建設股份有限公司',
  taxId: '12345678',
  representativeMasked: '陳○華',
};

/** 管理者連線的最小介面。PGlite 與 pg 的 Client 都符合。 */
export interface OwnerQuery {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * 組織的管理員建立組織來源的所有權人，同一交易寫入認領。tx 必須是管理員的組織脈絡。
 * 回傳新的所有權人編號與函式的回應（outcome 不是 created 時，編號沒有寫入）。
 */
export async function createTitleholder(
  tx: OrgTx,
  input: TitleholderInput = DEFAULT_NATURAL,
  id: string = newUlid(),
  now: Date = new Date(),
): Promise<{ id: string } & WriteResult> {
  const { rows } = await tx.query<WriteResult>('SELECT * FROM registry.create_titleholder($1, $2, $3, $4, $5, $6, $7)', [
    id,
    input.kind,
    input.name,
    input.taxId ?? null,
    input.representativeMasked ?? null,
    input.relation ?? 'own',
    now,
  ]);
  return { id, ...rows[0] };
}

/** 組織的管理員修改所有權人。傳入的是修改後的完整值。 */
export async function updateTitleholder(tx: OrgTx, id: string, input: TitleholderInput): Promise<WriteResult> {
  const { rows } = await tx.query<WriteResult>('SELECT * FROM registry.update_titleholder($1, $2, $3, $4, $5)', [
    id,
    input.kind,
    input.name,
    input.taxId ?? null,
    input.representativeMasked ?? null,
  ]);
  return rows[0];
}

/** 目前組織認領的所有權人，依認領先後。 */
export async function listTitleholders(tx: OrgTx): Promise<TitleholderRow[]> {
  const { rows } = await tx.query<TitleholderRow>('SELECT * FROM registry.list_titleholders()');
  return rows;
}

/** 依編號讀一位。讀不到時回 null。 */
export async function getTitleholder(tx: OrgTx, id: string): Promise<TitleholderRow | null> {
  const { rows } = await tx.query<TitleholderRow>('SELECT * FROM registry.get_titleholder($1)', [id]);
  return rows[0] ?? null;
}

/**
 * 用管理者連線建立謄本來源的所有權人（第一版）。核對函式的後續票上線前，測試只能這樣造資料。
 * orgId 有值時同時寫認領。單一語句寫三張表：延遲的約束觸發器在交易結束才檢查，單一語句已是一個交易。
 */
export async function seedTranscriptTitleholder(
  owner: OwnerQuery,
  input: TitleholderInput = DEFAULT_NATURAL,
  options: { id?: string; orgId?: string | null } = {},
): Promise<string> {
  const id = options.id ?? newUlid();
  await owner.query(
    `WITH core AS (INSERT INTO registry.titleholders (id, source) VALUES ($1, 'transcript') RETURNING id),
          ver AS (INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name, tax_id, representative_masked)
                  SELECT id, 1, $2, $3, $4, $5 FROM core RETURNING titleholder_id)
     INSERT INTO registry.titleholder_claims (titleholder_id, org_id)
     SELECT $1, $6::text WHERE $6::text IS NOT NULL`,
    [id, input.kind, input.name, input.taxId ?? null, input.representativeMasked ?? null, options.orgId ?? null],
  );
  return id;
}
