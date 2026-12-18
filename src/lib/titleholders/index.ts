import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';

// 所有權人的寫入入口與讀取（#855 丙段，規格 #416 的 #463、#492）。
// 建立只經 registry.create_titleholder：同一交易寫核心、第一版、認領、組織自己或外人，與稽核事件。資料庫另外檢查呼叫者是管理員。
// 外人（例如出租設備的公司）不當動產的預設持有人（registry.default_movable_holders）。

export const TITLEHOLDER_KINDS = ['natural_person', 'legal_entity', 'other'] as const;
export type TitleholderKind = (typeof TITLEHOLDER_KINDS)[number];
export const TITLEHOLDER_RELATIONS = ['own', 'external'] as const;
export type TitleholderRelation = (typeof TITLEHOLDER_RELATIONS)[number];

export interface NewTitleholder {
  kind: TitleholderKind;
  /** 自然人是遮罩姓名，法人與其他是完整名稱。 */
  name: string;
  taxId: string | null;
  representativeMasked: string | null;
  relation: TitleholderRelation;
}

export interface Titleholder {
  titleholder_id: string;
  resolved_id: string;
  source: 'transcript' | 'organization';
  kind: TitleholderKind;
  name: string;
  tax_id: string | null;
  representative_masked: string | null;
  version_no: number;
  /** 謄本來源的一律是 own（核對過的物件所有權人）。 */
  relation: TitleholderRelation;
}

export type CreateTitleholderResult = { ok: true; titleholder: Titleholder } | { ok: false; reason: 'invalid'; detail: string } | { ok: false; reason: 'forbidden' };

/** 呼叫者組織認領的所有權人，依認領先後，帶組織自己或外人。 */
export async function listOrgTitleholders(tx: OrgTx): Promise<Titleholder[]> {
  const { rows } = await tx.query<Omit<Titleholder, 'relation'>>('SELECT * FROM registry.list_titleholders()');
  const { rows: relations } = await tx.query<{ titleholder_id: string; relation: TitleholderRelation }>('SELECT * FROM registry.my_titleholder_relations()');
  const byId = new Map(relations.map((r) => [r.titleholder_id, r.relation]));
  // 與資料庫的 registry.titleholder_is_own 相同：謄本來源算組織自己的，組織來源沒有紀錄的不算
  return rows.map((row) => ({ ...row, relation: byId.get(row.titleholder_id) ?? (row.source === 'transcript' ? 'own' : 'external') }));
}

/**
 * 組織的管理員建立組織來源的所有權人。時間由呼叫端注入（示範資料能寫過去的時間）。
 * 不是管理員時資料庫丟 42501，這裡轉成 forbidden。
 */
export async function createTitleholder(tx: OrgTx, input: NewTitleholder, clock: { now?: Date } = {}): Promise<CreateTitleholderResult> {
  const id = newUlid();
  let outcome: { outcome: string; detail: string | null };
  try {
    await tx.query('SAVEPOINT create_titleholder');
    const { rows } = await tx.query<{ outcome: string; detail: string | null }>('SELECT * FROM registry.create_titleholder($1, $2, $3, $4, $5, $6, $7)', [
      id,
      input.kind,
      input.name,
      input.taxId,
      input.representativeMasked,
      input.relation,
      (clock.now ?? new Date()).toISOString(),
    ]);
    outcome = rows[0];
    await tx.query('RELEASE SAVEPOINT create_titleholder');
  } catch (error) {
    if ((error as { code?: string }).code !== '42501') throw error;
    await tx.query('ROLLBACK TO SAVEPOINT create_titleholder');
    return { ok: false, reason: 'forbidden' };
  }
  if (outcome.outcome !== 'created') return { ok: false, reason: 'invalid', detail: outcome.detail ?? outcome.outcome };
  const created = (await listOrgTitleholders(tx)).find((t) => t.titleholder_id === id);
  if (!created) throw new Error('所有權人已建立，但讀不到');
  return { ok: true, titleholder: created };
}

/** API 本文轉成建立的輸入。格式不合回錯誤訊息。 */
export function parseNewTitleholder(body: unknown): { ok: true; value: NewTitleholder } | { ok: false; error: string } {
  const record = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const optional = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
  if (!(TITLEHOLDER_KINDS as readonly unknown[]).includes(record.kind)) return { ok: false, error: '請選擇所有權人的種類' };
  if (typeof record.name !== 'string' || record.name.trim() === '') return { ok: false, error: '請填寫名稱' };
  if (!(TITLEHOLDER_RELATIONS as readonly unknown[]).includes(record.relation)) return { ok: false, error: '請選擇是組織自己的所有權人，還是外人' };
  return {
    ok: true,
    value: {
      kind: record.kind as TitleholderKind,
      name: record.name,
      taxId: optional(record.tax_id),
      representativeMasked: optional(record.representative_masked),
      relation: record.relation as TitleholderRelation,
    },
  };
}
