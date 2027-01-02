import { newUlid } from './ulid';
import type { WithTx } from './with-tx';

// 測試用的 party 種子（MIL-187）。收款帳戶的 holder_party_id 掛了 control.parties 的外鍵，
// 持有人也必須在組織成員或案件成員清單內，所以寫收款帳戶的測試要先有真實的 party。
// 用 app_rw 寫入：control.parties、users、org_memberships 對 app_rw 開放 INSERT，case_members 走組織脈絡。
//
// 名稱（migration 0611）：網站的連線寫入的當事人，名稱一律是 email 的 @ 前段。所以這裡把要的名稱放在 email 的 @ 前段，
// 存下來的帳號名稱就是它；名稱裡有空白、@ 或大寫（放不進 email）時，@ 前段改用 ID，帳號名稱也是 ID。
// seedCaseMember 另外把同一個名稱寫進主辦組織的姓名表（org.case_member_names），當成這個組織替他填的姓名。

const fitsEmailLocalPart = (name: string) => /^[^@\s]+$/.test(name) && name === name.toLowerCase();

/** 建立一個 party。email 的網域由 ID 衍生，所以不會撞號。 */
export async function seedParty(withTx: WithTx, orgId: string, displayName = '測試持有人'): Promise<string> {
  const id = newUlid();
  const local = fitsEmailLocalPart(displayName) ? displayName : id.toLowerCase();
  await withTx({ kind: 'org', orgId }, (tx) =>
    tx.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [id, `${local}@${id.toLowerCase()}.example.com`, displayName]),
  );
  return id;
}

/** 建立一個 party，並加為這個組織的成員。回傳 party ID。 */
export async function seedOrgMember(
  withTx: WithTx,
  orgId: string,
  displayName = '測試成員',
  role: 'admin' | 'staff' | 'viewer' = 'staff',
): Promise<string> {
  const partyId = await seedParty(withTx, orgId, displayName);
  await withTx({ kind: 'org', orgId }, async (tx) => {
    const userId = newUlid();
    await tx.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    await tx.query('INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)', [newUlid(), orgId, userId, role]);
  });
  return partyId;
}

/** 測試備資料用：寫入或改掉主辦組織替一列成員（$1）填的姓名（$2）。必須在主辦組織自己的交易執行（migration 0611）。 */
export const SET_MEMBER_NAME_SQL = `
  INSERT INTO org.case_member_names (id, org_id, case_id, display_name)
  SELECT m.id, m.org_id, m.case_id, $2 FROM org.case_members m WHERE m.id = $1
  ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name`;

/** 測試備資料用：清掉主辦組織替一件案件（$1）的成員填的姓名，變成上線前就有的成員的樣子。 */
export const CLEAR_CASE_MEMBER_NAMES_SQL = `DELETE FROM org.case_member_names WHERE case_id = $1`;

/** 把已存在的 party 加為案件成員。案件要先存在（seedCases）。回傳 party ID。 */
export async function seedCaseMember(
  withTx: WithTx,
  orgId: string,
  caseId: string,
  partyId: string,
  options: { relation?: string; ended?: boolean } = {},
): Promise<string> {
  const id = newUlid();
  await withTx({ kind: 'org', orgId }, async (tx) => {
    await tx.query(
      options.ended
        ? `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period)
           VALUES ($1, $2, $3, $4, $5, tstzrange(now() - interval '2 days', now() - interval '1 day', '[)'))`
        : `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`,
      [id, orgId, caseId, partyId, options.relation ?? 'lessee'],
    );
    // 當事人的名稱當成這個組織替他填的姓名，寫進主辦組織自己的表
    await tx.query(
      `INSERT INTO org.case_member_names (id, org_id, case_id, display_name)
       SELECT $1, $2, $3, btrim(p.display_name) FROM control.parties p WHERE p.id = $4 AND btrim(p.display_name) <> ''`,
      [id, orgId, caseId, partyId],
    );
  });
  return partyId;
}
