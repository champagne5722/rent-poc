import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { findOrCreateParty, insertCaseMember } from '../case-store';
import { withTx } from '../pg/database';
import { TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';

// 點交證明整合測試的資料準備（MIL-138 段二）。只給測試引用。
// 在 orgA 建案件、完成的合約、承租人成員與一筆點交紀錄（含一張照片）。出租人是 actAs 的帳號（TEST_PARTY_ID）。

const PAST = new Date('2026-01-01T00:00:00.000Z');

export type CertificateCaseVariant = 'managed' | 'self_managed' | 'sublease' | 'master_lease';

export interface CertificateSeedOptions {
  variant?: CertificateCaseVariant;
  state?: string;
  lessees?: Array<{ email: string; name: string }>;
  /** 點交紀錄的狀態。預設已確認。 */
  record?: 'draft' | 'pending' | 'confirmed';
  recordKind?: 'move_in' | 'move_out';
  /** 合約的甲方與乙方欄位。轉租與包租案件的業者一方要與登錄的當事人簽署人一致。 */
  landlord?: { name: string; email: string };
  tenant?: { name: string; email: string };
  /**
   * 案件與合約已經建好（例如走 POST /api/contracts 建的租賃代管案件）：不建案件、合約與出租人成員，
   * 只補承租人與點交紀錄。案件與合約由呼叫端保證完成。
   */
  existing?: { caseId: string; contractId: string };
}

export interface CertificateCaseSeed {
  caseId: string;
  recordId: string;
  contractId: string;
  lessees: Record<string, string>;
}

const CASE_COLUMNS: Record<CertificateCaseVariant, string> = {
  managed: `'lease', 'managed'`,
  self_managed: `'lease', 'self_managed'`,
  sublease: `'sublease', NULL`,
  master_lease: `'master_lease', NULL`,
};
const CONTRACT_TYPES: Record<CertificateCaseVariant, string> = { managed: 'lease', self_managed: 'lease', sublease: 'sublease', master_lease: 'master_lease' };

export async function seedCertificateCase(kit: RouteDb, opts: CertificateSeedOptions = {}): Promise<CertificateCaseSeed> {
  const variant = opts.variant ?? 'managed';
  const caseId = opts.existing?.caseId ?? newUlid();
  const contractId = opts.existing?.contractId ?? newUlid();
  const recordId = newUlid();
  const lessees: Record<string, string> = {};
  const lesseeList = opts.lessees ?? [{ email: 'lessee1@example.com', name: '王大同' }];
  await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    if (!opts.existing) {
      const [caseKind, businessType] = CASE_COLUMNS[variant].split(', ');
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title)
         VALUES ($1, $2, ${caseKind}, $3, ${businessType}, '信義路三段 3 樓')`,
        [caseId, kit.orgA, opts.state ?? 'active'],
      );
      await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, contract_type, status, fields) VALUES ($1, $2, $3, $4, 'completed', $5::jsonb)`, [
        contractId,
        kit.orgA,
        caseId,
        CONTRACT_TYPES[variant],
        JSON.stringify({
          landlordName: opts.landlord?.name ?? '林屋主',
          landlordEmail: opts.landlord?.email ?? 'owner@example.com',
          tenantName: opts.tenant?.name ?? lesseeList[0].name,
          tenantEmail: opts.tenant?.email ?? lesseeList[0].email,
          equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }],
        }),
      ]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
      await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    }
    for (const [i, lessee] of lesseeList.entries()) {
      const partyId = await findOrCreateParty(tx, lessee.email, lessee.name);
      await insertCaseMember(tx, caseId, { partyId, relation: i === 0 ? 'lessee' : 'co_lessee' }, PAST);
      lessees[lessee.email] = partyId;
    }
    // 包租案件的承租人是業者（主辦組織）的簽署人：要是主辦組織的成員，成員列才算數（migration 0610）
    if (variant === 'master_lease') {
      for (const partyId of Object.values(lessees)) {
        await tx.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT (party_id) DO NOTHING`, [newUlid(), partyId]);
        await tx.query(
          `INSERT INTO control.org_memberships (id, org_id, user_id, role)
           SELECT $1, $2, u.id, 'staff' FROM control.users u
            WHERE u.party_id = $3 AND NOT EXISTS (SELECT 1 FROM control.org_memberships m WHERE m.org_id = $2 AND m.user_id = u.id)`,
          [newUlid(), kit.orgA, partyId],
        );
      }
    }
    // 點交紀錄：直接寫入並依序走到指定狀態（觸發器照常生效）
    await tx.query(
      `INSERT INTO org.inspection_records (id, org_id, case_id, kind, inspected_on, electricity_reading, gas_reading, equipment_rows, note, created_by_party_id)
       VALUES ($1, $2, $3, $4, '2026-12-01', 1234.5, 56, $5::jsonb, '整體良好', $6)`,
      [
        recordId,
        kit.orgA,
        caseId,
        opts.recordKind ?? 'move_in',
        JSON.stringify([
          {
            rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '正常', note: '',
            ...(opts.recordKind === 'move_out' ? { current: { movableId: '01MVB0000000000000BHVEJFKE', name: '冷氣', model: null, quantity: 1 }, notInUnit: false } : {}),
          },
        ]),
        TEST_PARTY_ID,
      ],
    );
    const photoId = newUlid();
    await tx.query(
      `INSERT INTO org.inspection_photos (id, org_id, case_id, record_id, row_no, caption, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
       VALUES ($1, $2, $3, $4, 0, '冷氣外觀', $5, $6, 'image/jpeg', 10, 'ac.jpg', $7)`,
      [photoId, kit.orgA, caseId, recordId, `org/${kit.orgA}/inspection/${recordId}/${photoId}.jpg`, 'a'.repeat(64), TEST_PARTY_ID],
    );
    const record = opts.record ?? 'confirmed';
    if (record === 'draft') return;
    await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [recordId, TEST_PARTY_ID]);
    if (record === 'pending') return;
    for (const [i, partyId] of Object.values(lessees).entries()) {
      // 確認列的寫入者必須是承租人本人（migration 0341）：交易內把行為者換成這位承租人
      await tx.query(`SELECT set_config('app.party_id', $1, true)`, [partyId]);
      await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [
        newUlid(),
        kit.orgA,
        caseId,
        recordId,
        partyId,
        i === 0 ? 'lessee' : 'co_lessee',
      ]);
    }
    await tx.query(`SELECT set_config('app.party_id', '', true)`);
    await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [recordId]);
  });
  return { caseId, recordId, contractId, lessees };
}

