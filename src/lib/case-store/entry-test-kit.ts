import { ATTACH_CONTRACT_SQL } from './link-sql';
import { createHash } from 'node:crypto';
import { createPropertyAt } from '../ownership/test-kit';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import { TEST_PARTY_ID, TEST_USER_ID, type nextAnchorKey, type RouteDb } from '../pg/route-test-kit';
import type { RosterInput } from '../ownership/roster';

// 測試用：備好「從物件建立案件」需要的資料（MIL-209）。只給 setupRouteDb 的測試用，用 app_owner 直接寫。
// 資格事實的來源是 registry 的業別、證書與任職，以及組織成員（registry.org_employments 要成員脈絡）。

export interface PracticeSeedOptions {
  orgId: string;
  /** 各業別的狀態。預設代管與包租都是 verified。null 代表沒有登錄這個業別。 */
  licenses?: {
    management?: 'pending' | 'verified' | 'lapsed' | null;
    master_lease?: 'pending' | 'verified' | 'lapsed' | null;
    /** 經紀業別。預設沒有登錄（MIL-200：居間只限自己兼營經紀業的組織）。 */
    brokerage?: 'pending' | 'verified' | 'lapsed' | null;
  };
  /** 預設有一位已驗證、任職中的租賃住宅管理人員。 */
  withManager?: boolean;
  /** 另有一位已驗證、任職中的不動產經紀人（#855）。party 與 email 由呼叫端給。 */
  broker?: { partyId: string; email: string; name: string };
  /** 管理人員的 party。預設是 route 測試的固定帳號。同一個 party 的同一種證書只能有一位，第二個業者組織要另給一個 party。 */
  managerPartyId?: string;
}

/** 把一個組織備成可建包租、轉租與代管案件的執業主體（走資料庫直接寫，不走送件流程）。 */
export async function seedPracticeOrg(kit: RouteDb, options: PracticeSeedOptions): Promise<void> {
  const licenses = { management: 'verified', master_lease: 'verified', brokerage: null, ...options.licenses } as Record<
    'management' | 'master_lease' | 'brokerage',
    string | null
  >;
  const entityId = newUlid();
  const key = `rental_housing_manager:112:內授營:${Math.floor(100000 + Math.random() * 899999)}`;
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, $2, '測試管理公司', 'company', $3)`, [
      entityId,
      String(Math.floor(10000000 + Math.random() * 89999999)),
      options.orgId,
    ]);
    for (const kind of ['management', 'master_lease', 'brokerage'] as const) {
      if (licenses[kind] !== null) {
        // 登記證字號（permit_no）：委託管理合約的第十五條印它（MIL-212）。測試用固定格式加隨機序號
        await db.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state, permit_no) VALUES ($1, $2, $3, $4, $5)`, [
          newUlid(),
          entityId,
          kind,
          licenses[kind],
          `測試字第${Math.floor(100000 + Math.random() * 899999)}號`,
        ]);
      }
    }
    // registry.org_employments 要求呼叫者是組織成員
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [TEST_USER_ID, TEST_PARTY_ID]);
    await db.query(
      `INSERT INTO control.org_memberships (id, org_id, user_id, role)
       SELECT $1, $2, $3, 'admin' WHERE NOT EXISTS (SELECT 1 FROM control.org_memberships WHERE org_id = $2 AND user_id = $3)`,
      [newUlid(), options.orgId, TEST_USER_ID],
    );
    if (options.broker) {
      const id = newUlid();
      const serial = String(Math.floor(100000 + Math.random() * 899999));
      const brokerKey = `real_estate_broker:112:北市地登:${serial}`;
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [options.broker.partyId, options.broker.email, options.broker.name]);
      await db.query(
        `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
         VALUES ($1, $2, 'real_estate_broker', '112', '北市地登', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
        [id, options.broker.partyId, serial, brokerKey],
      );
      await db.query(
        `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
         VALUES ($1, $2, $3, 'real_estate_broker', $4, 'verified', '2026-01-01')`,
        [newUlid(), id, brokerKey, entityId],
      );
    }
    if (options.withManager === false) return;
    const practitionerId = newUlid();
    const managerPartyId = options.managerPartyId ?? TEST_PARTY_ID;
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '管理人員') ON CONFLICT DO NOTHING`, [managerPartyId, `manager-${managerPartyId.toLowerCase()}@example.com`]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitionerId, managerPartyId, key.split(':')[3], key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', $4, 'verified', '2026-01-01')`,
      [newUlid(), practitionerId, key, entityId],
    );
  });
}

/** 同一個業者組織再加一位已驗證、任職中的執業人員，用來測改派。證書字號是「113內授營」或「113北市地登」加 serial。 */
export async function seedAnotherPractitioner(
  kit: RouteDb,
  options: { orgId: string; kind: 'rental_housing_manager' | 'real_estate_broker'; name: string; email: string; serial: string },
): Promise<void> {
  const word = options.kind === 'rental_housing_manager' ? '內授營' : '北市地登';
  const key = `${options.kind}:113:${word}:${options.serial}`;
  const [partyId, practitionerId] = [newUlid(), newUlid()];
  await kit.asOwner(async (db) => {
    await db.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, options.email, options.name]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, $3, '113', $4, $5, $6, '2024-03-01', '2036-03-01', 'verified')`,
      [practitionerId, partyId, options.kind, word, options.serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       SELECT $1, $2, $3, $4, id, 'verified', '2026-01-01' FROM registry.practice_entities WHERE org_id = $5`,
      [newUlid(), practitionerId, key, options.kind, options.orgId],
    );
  });
}

/**
 * 備好一份自家的有效委託管理案件，委託標的含這個物件（代管的租賃案件要連到它）。
 * 結構與 `findCoveringMandateCase` 查的一致：案件的目前合約有一列委託標的，`rental_unit_id` 是租賃單位（MIL-212）。
 */
export async function seedMandateCase(
  kit: RouteDb,
  input: { orgId: string; propertyId: string; state?: 'draft' | 'active'; rentalUnitId?: string; mandatorPartyId?: string },
): Promise<string> {
  const caseId = newUlid();
  const contractId = newUlid();
  // 委託人：代管的租賃案件的出租人取自委託管理案件的 mandator 成員（MIL-212 資料段二）。沒指定時建一個新的當事人
  const mandatorPartyId = input.mandatorPartyId ?? newUlid();
  // 清單的列指向租賃單位（MIL-212）。沒指定時，用業者自己看得到的物件列對回去（有來源的列在申請有效時看得到）
  const rentalUnitId =
    input.rentalUnitId ??
    (await withTx({ kind: 'org', orgId: input.orgId, partyId: TEST_PARTY_ID }, async (tx) => {
      const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [input.propertyId]);
      return rows[0]?.rental_unit_id ?? null;
    }));
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [input.orgId]);
    await db.query(
      `INSERT INTO org.contracts (id, org_id, property_id, contract_type, fields, signature_fields) VALUES ($1, $2, NULL, 'management', '{}'::jsonb, '[]'::jsonb)`,
      [contractId, input.orgId],
    );
    await db.query(
      `INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, $3, 'management', '測試委託管理案件')`,
      [caseId, input.orgId, input.state ?? 'active'],
    );
    await db.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    await db.query(
      `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
       VALUES ($1, $2, $3, 0, $4, '物件', '地址', '["rent"]'::jsonb, $5)`,
      [newUlid(), input.orgId, contractId, input.propertyId, rentalUnitId],
    );
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試委託人') ON CONFLICT (id) DO NOTHING`, [
      mandatorPartyId,
      `mandator-${mandatorPartyId.toLowerCase()}@example.com`,
    ]);
    await db.query(
      `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period)
       VALUES ($1, $2, $3, $4, 'mandator', tstzrange(now() - interval '1 day', NULL, '[)'))`,
      [newUlid(), input.orgId, caseId, mandatorPartyId],
    );
  });
  return caseId;
}

export interface ActiveMandate {
  caseId: string;
  contractId: string;
  mandatorPartyId: string;
}

/**
 * 備好一份真正生效的委託管理（MIL-212 資料段二）：申請已完成，委託管理案件有來源申請、生效中，目前合約已完成，
 * 清單有申請含的那個單位與指定的委託範圍，屋主是 mandator 成員。結構與正式流程寫出來的一致，`registry.on_behalf_mandate` 讀得到。
 * 前提：`grantPropertyToPractice` 已備好已接受的申請與業者的物件列。順序與觸發器的守門一致：先寫清單，最後才把申請轉成已完成。
 * `scopes` 是清單存的範圍字串（`rent_collection`、`deposit_management`、`repair`、`handover`）。
 */
export async function activateMandate(
  kit: RouteDb,
  input: {
    practiceOrgId: string;
    granted: GrantedProperty;
    mandatorPartyId: string;
    scopes: string[];
    /** 委託期間的最後一天（YYYY-MM-DD）。預設沒有期限。 */
    validUntil?: string | null;
    /**
     * 停在哪個階段（MIL-246）。預設 `active`：案件生效中、申請已完成。`signing` 停在全員簽完的前一刻：案件簽署中、
     * 合約已簽完、申請仍是已接受，測試再用 `onContractOutcomeForCase` 走真正的完成路徑（案件轉生效、連結任務、申請轉已完成）。
     */
    stage?: 'active' | 'signing';
  },
): Promise<ActiveMandate> {
  const caseId = newUlid();
  const contractId = newUlid();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試委託人') ON CONFLICT (id) DO NOTHING`, [
      input.mandatorPartyId,
      `mandator-${input.mandatorPartyId.toLowerCase()}@example.com`,
    ]);
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [input.practiceOrgId]);
    try {
      await db.query(
        `INSERT INTO org.cases (id, org_id, state, case_kind, title, rental_unit_id, source_request_id, term_end)
         VALUES ($1, $2, 'draft', 'management', '測試委託管理案件', $3, $4, $5::date)`,
        [caseId, input.practiceOrgId, input.granted.unitId, input.granted.requestId, input.validUntil ?? null],
      );
      await db.query(
        `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id)
         VALUES ($1, $2, NULL, 'management', 'draft', '{}'::jsonb, '[]'::jsonb, $3)`,
        [contractId, input.practiceOrgId, caseId],
      );
      await db.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
         VALUES ($1, $2, $3, 0, $4, '物件', '地址', $5::jsonb, $6)`,
        [newUlid(), input.practiceOrgId, contractId, input.granted.propertyId, JSON.stringify(input.scopes), input.granted.unitId],
      );
      await db.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await db.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period)
         VALUES ($1, $2, $3, $4, 'mandator', tstzrange(now() - interval '1 day', NULL, '[)'))`,
        [newUlid(), input.practiceOrgId, caseId, input.mandatorPartyId],
      );
      await db.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, input.stage === 'signing' ? 'signing' : 'active']);
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
      if (input.stage !== 'signing') {
        await db.query(`UPDATE registry.mandate_requests SET status = 'completed', contract_sent_at = coalesce(contract_sent_at, now()) WHERE id = $1`, [
          input.granted.requestId,
        ]);
      }
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  return { caseId, contractId, mandatorPartyId: input.mandatorPartyId };
}

/**
 * 把案件推到 active，並讓案件目前的合約是已簽完（`completed`）。包租案件建立時是 draft，轉租案件要連到 active 而且合約已簽完的包租案件
 * （MIL-211：案件狀態在業者自己的表，轉租案件另看包租合約）。案件沒有合約時補一份已完成的合約，有合約時把它改成已完成。
 * 租期預設 2027-01-01 到 2029-12-31，已經有租期的合約不改。這是測試用的直接寫入，走 app_owner。
 */
export async function activateCase(kit: RouteDb, orgId: string, caseId: string, term: { startDate: string; endDate: string } = { startDate: '2027-01-01', endDate: '2029-12-31' }): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      const { rows } = await db.query<{ current_contract_id: string | null }>('SELECT org.case_contract_id(org_id, id) AS current_contract_id FROM org.cases WHERE id = $1', [caseId]);
      let contractId = rows[0]?.current_contract_id ?? null;
      if (contractId === null) {
        contractId = newUlid();
        await db.query(
          `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id)
           VALUES ($1, $2, NULL, 'master_lease', 'completed', $3::jsonb, '[]'::jsonb, $4)`,
          [contractId, orgId, JSON.stringify(term), caseId],
        );
        await db.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      } else {
        // 內容與離開草稿在同一個 UPDATE：合約離開草稿之後內容凍結（0317）。路由建的合約租期是空字串，換成預設值
        await db.query(
          `UPDATE org.contracts SET status = 'completed',
                  fields = fields || jsonb_build_object(
                    'startDate', coalesce(nullif(fields->>'startDate', ''), $3::text),
                    'endDate', coalesce(nullif(fields->>'endDate', ''), $4::text))
            WHERE id = $1 AND org_id = $2`,
          [contractId, orgId, term.startDate, term.endDate],
        );
      }
      // 正式流程送簽時由合約寫進案件的租期
      await db.query(
        `UPDATE org.cases k SET term_start = (c.fields->>'startDate')::date, term_end = (c.fields->>'endDate')::date
           FROM org.contracts c WHERE k.id = $1 AND c.org_id = k.org_id AND c.id = $2`,
        [caseId, contractId],
      );
      // 包租案件要附件二完成才生效（ADR-0112 決議 5）。完成時資料庫登錄「轉租同意」的出租權源，轉租送簽讀它（#855 丙段）
      const { rows: kinds } = await db.query<{ case_kind: string }>('SELECT case_kind FROM org.cases WHERE id = $1', [caseId]);
      if (kinds[0]?.case_kind === 'master_lease') {
        const { rows: done } = await db.query(`SELECT 1 FROM org.documents WHERE case_id = $1 AND document_type = 'sublease_consent' AND status = 'completed'`, [caseId]);
        if (done.length === 0) {
          const documentId = newUlid();
          await db.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'sublease_consent')`, [documentId, orgId, caseId]);
          await db.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]);
          await db.query(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [documentId]);
        }
      }
      await db.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
}

export interface GrantedProperty {
  /** 業者組織自己的物件列 ID（有來源，申請有效時讀得到）。 */
  propertyId: string;
  unitId: string;
  /** 屋主組織自己的物件列 ID。 */
  ownerPropertyId: string;
  requestId: string;
}

/**
 * 業者因為一份已接受的申請持有屋主的一個已核對的物件（MIL-210 後半資料段二）。取代舊測試給業者植入已核對節點的寫法：
 * 業者組織沒有任何所有權節點，物件的核對狀態來自申請。
 * 屋主組織（預設 kit.orgB）走真實流程登錄並核對物件，registry 寫一份已接受的申請，業者組織建一列來源列
 * （正式流程在 accept_mandate_request 裡建，這裡用 app_owner 寫，與它相同的身分）。
 * 業者組織必須先用 seedPracticeOrg 備好執業主體與管理人員。
 */
export async function grantPropertyToPractice(
  kit: RouteDb,
  input: {
    practiceOrgId: string;
    ownerOrgId?: string;
    kind?: 'management' | 'master_lease' | 'letting_mandate';
    name?: string;
    /** 業者那一列的地址。刊登的測試要能解析縣市區。 */
    address?: string;
    /** 申請建好之後，讓接受時指派的管理人員失效，模擬「沒有可簽章的專任管理人員」。 */
    lapseManager?: boolean;
    /** 屋主已經有的已核對物件（共有人各自送申請時用）。沒帶時建一個新的。 */
    ownerPropertyId?: string;
    /** 新建物件時的所有權部（共有）。 */
    roster?: RosterInput;
    /** 新建物件時的建號。兩位共有人用同一個建號登錄。 */
    anchorKey?: ReturnType<typeof nextAnchorKey>;
    /** 送出申請的屋主 party（MIL-239）。沒帶時是空值，代表舊的申請沒有記錄送出者。 */
    submittedByPartyId?: string;
    /** 屋主同意告知的版本（MIL-212）。有送出者時預設 1。傳 null 是還沒同意告知，業者讀不到委託人。 */
    principalNoticeVersion?: number | null;
    /** 新建物件時，送件裡屋主主張的姓名（#1286）。預設「王大明」。 */
    ownerName?: string;
  },
): Promise<GrantedProperty> {
  const ownerOrgId = input.ownerOrgId ?? kit.orgB;
  const ownerPropertyId =
    input.ownerPropertyId ??
    (await createPropertyAt(kit, 'verified', {
      orgId: ownerOrgId,
      ...(input.name ? { name: input.name } : {}),
      ...(input.roster ? { roster: input.roster } : {}),
      ...(input.anchorKey ? { anchorKey: input.anchorKey } : {}),
      ...(input.ownerName ? { claimedOwner: input.ownerName } : {}),
    }));
  const unitId = await withTx({ kind: 'org', orgId: ownerOrgId, partyId: TEST_PARTY_ID }, async (tx) => {
    const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [ownerPropertyId]);
    return rows[0].rental_unit_id;
  });
  const requestId = newUlid();
  const propertyId = newUlid();
  await kit.asOwner(async (db) => {
    const { rows: entity } = await db.query<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [input.practiceOrgId]);
    const { rows: manager } = await db.query<{ id: string }>(
      `SELECT id FROM registry.practitioner_employments WHERE entity_id = $1 AND certificate_kind = $2 LIMIT 1`,
      [entity[0].id, input.kind === 'letting_mandate' ? 'real_estate_broker' : 'rental_housing_manager'],
    );
    const created = new Date(Date.now() - 3000 * 3_600_000);
    await db.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at,
          owner_org_id, claimed_at, submitted_at, accepted_at, manager_employment_id, submitted_by_party_id,
          principal_notice_version, principal_notice_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'accepted', $7, $8, $9, $7, $10, $11, $12, $13, $14::integer, CASE WHEN $14::integer IS NULL THEN NULL ELSE $10::timestamptz END)`,
      [
        requestId, input.kind ?? 'management', input.practiceOrgId, entity[0].id, TEST_PARTY_ID, createHash('sha256').update(requestId).digest('hex'),
        created, new Date(created.getTime() + 168 * 3_600_000), ownerOrgId, new Date(Date.now() - 1000 * 3_600_000), new Date(Date.now() - 3_600_000),
        manager[0]?.id ?? null, input.submittedByPartyId ?? null,
        input.submittedByPartyId ? (input.principalNoticeVersion === undefined ? 1 : input.principalNoticeVersion) : null,
      ],
    );
    await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, unitId]);
    if (input.lapseManager && manager[0]) {
      await db.query(`UPDATE registry.practitioner_employments SET state = 'lapsed', ended_on = '2026-02-01' WHERE id = $1`, [manager[0].id]);
    }
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [input.practiceOrgId]);
    try {
      // 與 accept_mandate_request 相同：同一個單位舊的來源列由新的取代
      await db.query(`SELECT set_config('app.superseded_unit', $1, false)`, [unitId]);
      await db.query('UPDATE org.properties SET archived_at = now() WHERE org_id = $1 AND rental_unit_id = $2 AND archived_at IS NULL', [input.practiceOrgId, unitId]);
      await db.query(`SELECT set_config('app.superseded_unit', '', false)`);
      await db.query(
        `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '地址', $5, $4)`,
        [propertyId, input.practiceOrgId, unitId, requestId, input.address ?? '地址'],
      );
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  return { propertyId, unitId, ownerPropertyId, requestId };
}

/**
 * 讓一個已存在的代管租賃案件有一份有效的委託（MIL-245）。凍結規則上線後，主辦組織對代管租賃案件的寫入都要有有效的委託，
 * 直接用 SQL 植入的代管案件（沒有申請與委託管理案件）會被擋下。這個函式備好真正生效的委託（申請已完成、委託管理案件生效中、
 * 清單有這個單位），並把租賃案件的租賃單位改成受託的單位。業者組織還沒備好執業主體時，順便備好。
 * 回傳的 `mandate.caseId` 是委託管理案件，終止它就讓租賃案件的委託失效。
 */
export async function attachValidMandate(
  kit: RouteDb,
  input: { practiceOrgId: string; leaseCaseId: string; scopes?: string[]; mandatorPartyId?: string; validUntil?: string | null },
): Promise<{ granted: GrantedProperty; mandate: ActiveMandate }> {
  const hasEntity = await kit.asOwner(
    async (db) => (await db.query('SELECT 1 FROM registry.practice_entities WHERE org_id = $1', [input.practiceOrgId])).rows.length > 0,
  );
  if (!hasEntity) await seedPracticeOrg(kit, { orgId: input.practiceOrgId });
  const mandatorPartyId = input.mandatorPartyId ?? newUlid();
  // 申請記錄送出者，外鍵指向 control.parties，所以委託人要先存在
  await kit.asOwner((db) =>
    db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試委託人') ON CONFLICT (id) DO NOTHING`, [
      mandatorPartyId,
      `mandator-${mandatorPartyId.toLowerCase()}@example.com`,
    ]),
  );
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: input.practiceOrgId, kind: 'management', submittedByPartyId: mandatorPartyId });
  const mandate = await activateMandate(kit, {
    practiceOrgId: input.practiceOrgId,
    granted,
    mandatorPartyId,
    scopes: input.scopes ?? ['repair', 'handover', 'rent_collection', 'deposit_management'],
    validUntil: input.validUntil ?? null,
  });
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [input.practiceOrgId]);
    try {
      await db.query('UPDATE org.cases SET rental_unit_id = $2 WHERE id = $1', [input.leaseCaseId, granted.unitId]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  return { granted, mandate };
}

/**
 * 把屋主組織登記成代辦帳號（不能登入）。委託結束後沒有屋主能接手，案件仍由業者經手，由業者的管理員結束（#1594）。
 * 沒有登記的屋主，委託結束時案件就換手，業者讀不到。
 */
export async function markProxyOwner(kit: RouteDb, requestId: string): Promise<void> {
  const [partyId, userId] = [newUlid(), newUlid()];
  await kit.asOwner(async (db) => {
    const { rows } = await db.query<{ done: boolean }>('SELECT EXISTS (SELECT 1 FROM registry.proxy_owners p JOIN registry.mandate_requests r ON r.owner_org_id = p.org_id WHERE r.id = $1) AS done', [requestId]);
    if (rows[0].done) return;
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '代辦屋主')`, [partyId, `owner-${partyId.toLowerCase()}@proxy.invalid`]);
    await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    await db.query('INSERT INTO registry.proxy_owners (org_id, user_id, party_id, request_id) SELECT r.owner_org_id, $2, $3, r.id FROM registry.mandate_requests r WHERE r.id = $1', [requestId, userId, partyId]);
  });
}
