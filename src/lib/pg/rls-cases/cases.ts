// 案件（org.cases、case_members、case_member_names、case_events）。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, DefinerOnlyTable, OrgTableCase, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

async function seedCase(tx: OrgTx, orgId: string): Promise<string> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title)
     VALUES ($1, $2, 'lease', 'draft', 'self_managed', '滲透測試案件')`,
    [id, orgId],
  );
  return id;
}

const orgTables: Record<string, OrgTableCase> = {
  'org.cases': {
    async seed(tx, orgId) {
      return seedCase(tx, orgId);
    },
  },
  'org.case_members': {
    async seed(tx, orgId) {
      const caseId = await seedCase(tx, orgId);
      // 全域的 party 固定一個：兩個組織各寫一列都要成功（陷阱 6），control.parties 不屬於任何組織
      await tx.query(
        `INSERT INTO control.parties (id, email, display_name)
         VALUES ('0000000000000000000000PEN1', 'penetration-member@example.com', '滲透測試成員')
         ON CONFLICT DO NOTHING`,
      );
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation)
         VALUES ($1, $2, $3, '0000000000000000000000PEN1', 'lessor')`,
        [id, orgId, caseId],
      );
      return id;
    },
  },
  'org.case_member_names': {
    // 主辦組織替一列成員填的姓名（migration 0611）。主鍵就是成員列的編號
    async seed(tx, orgId) {
      const caseId = await seedCase(tx, orgId);
      await tx.query(
        `INSERT INTO control.parties (id, email, display_name)
         VALUES ('0000000000000000000000PEN1', 'penetration-member@example.com', '滲透測試成員')
         ON CONFLICT DO NOTHING`,
      );
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation)
         VALUES ($1, $2, $3, '0000000000000000000000PEN1', 'co_lessee')`,
        [id, orgId, caseId],
      );
      await tx.query(`INSERT INTO org.case_member_names (id, org_id, case_id, display_name) VALUES ($1, $2, $3, '滲透測試姓名')`, [id, orgId, caseId]);
      return id;
    },
  },
  'org.case_events': {
    // 寫入後不得修改也不得刪除：trigger 比 RLS 的 WITH CHECK 先執行（同 org.signature_records）
    blockedUpdateMessage: /案件事件寫入後不得修改或刪除/,
    async seed(tx, orgId) {
      const caseId = await seedCase(tx, orgId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.case_events (id, org_id, case_id, type, occurred_at) VALUES ($1, $2, $3, 'created', now())`,
        [id, orgId, caseId],
      );
      return id;
    },
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.cases': {
    readableBy: ['lessor', 'lessee', 'co_lessee', 'mandator', 'mandatary', 'owner', 'practitioner', 'broker'],
    note: '含租期欄位，所以轉租案件的 owner 只讀這一張（P0-09 AC5）',
  },
  'org.case_members': {
    readableBy: ['lessor', 'mandator', 'mandatary'],
    note: '其他關係只讀自己的列（self_read，ADR-0012 決議 7）',
  },
  'org.case_member_names': {
    readableBy: [],
    note: '主辦組織替成員填的姓名（#1783）。任何關係的案件成員都讀不到，本人也讀不到；主辦組織以外的交易把組織切到主辦組織也讀不到（app.home_org_id）',
  },
  'org.case_events': { readableBy: ['lessor', 'mandator', 'mandatary'], note: '' },
};

// 靠在職身分才有的案件成員列（migration 0610）
const SEAT_BASIS_PURPOSE = '每個簽章席位是哪個組織派的，含所有組織。只有案件成員表的觸發器與 0610 的補資料寫入';
const registryTables: Record<string, RegistryTableCase> = {
  'registry.case_seat_basis': { purpose: SEAT_BASIS_PURPOSE },
};
const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.case_seat_basis': {
    reason: `${SEAT_BASIS_PURPOSE}。app_rw 沒有任何權限，只由 org.case_member_staff_org（不開放給 app_rw）讀：簽章席位算不算數，看派這個席位的組織；對外只經 org.case_member_live 回是或否`,
  },
};
const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.hold_own_practice_entities': {
    probe: (tx) => tx.query('SELECT registry.hold_own_practice_entities(ARRAY[$1]) AS own', [newUlid()]).then((r) => r.rows),
    reason: '參數是執業主體的編號，不是物件或租賃單位的編號。別的組織的與不存在的回答相同，在 case-member-staff-gate.guard.test.ts 比對',
    disclosure: { kind: 'none', reason: '只回布林：傳入的執業主體是不是全部屬於目前的組織。別的組織的和不存在的都是 false，分不出來。不回名稱、統編與所屬組織' },
  },
  'registry.case_member_basis_review': {
    probe: null,
    reason: '沒有參數。營運者專用，先呼叫 assert_operator()，組織脈絡呼叫會被拒',
    disclosure: {
      kind: 'matrix',
      reason: '營運者專用。只回原因代碼與組織、案件、成員列的編號，不回姓名、Email、統編與證號。其他關係一律被拒',
      variants: [
        {
          label: '列出查不到依據的案件成員列',
          call: (tx) => tx.query('SELECT * FROM registry.case_member_basis_review()').then((r) => r.rows),
          expected: { default: 'denied', by: { operator: [] } },
        },
      ],
    },
  },
};

export const casesRls: RlsRegistration = { orgTables, caseScopedReads, registryTables, definerOnlyTables, registryFunctions };
