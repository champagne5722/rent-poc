import type { ControlTx } from '../pg/with-tx';
import { newOpaqueId, newUlid } from '../pg/ulid';
import { bootstrapGrants, seedOwnerEmails, seedOwnerGrants, type BootstrapGrant } from './bootstrap';
import { SEED_OWNER_ORG_NAME } from './config';
import { displayNameFromEmail } from './email';

// 帳號與可用身分（control.parties、users、org_memberships）。都在 control 脈絡的交易內呼叫。

export interface Account {
  userId: string;
  partyId: string;
  displayName: string;
}

/**
 * 明確建立帳號：依 email 找或建帳號（party 與 user），不補任何成員資格（#424）。
 * 登入、註冊、種子與測試工具都呼叫這一個函式，帳號種類只需在這裡加。能重複呼叫：帳號已存在時沿用，created 是 false。
 * party 可能早就存在：承租人在登入前，送簽時就會依 email 建 party（MIL-115）。那時的名稱同樣由 email 推導
 * （case-store 的 findOrCreateParty；資料庫的觸發器也只讓應用程式寫入這個名稱，migration 0611），
 * 組織替他填的姓名不寫進 party，所以帳號名稱不會是別人先定下的。
 * 並發建立同一個 email 只會有一個 party 與一個 user：UNIQUE(email) 與 UNIQUE(party_id) 擋下重複，
 * ON CONFLICT 讓後到的請求直接沿用。同一時間只有一個請求的 created 是 true。
 */
export async function createAccount(
  tx: ControlTx,
  input: { email: string; now: Date },
): Promise<{ account: Account; created: boolean }> {
  const { email, now } = input;
  const at = now.toISOString();

  await tx.query(
    `INSERT INTO control.parties (id, email, display_name, created_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING`,
    // 當事人的編號不帶建立時間（見 newOpaqueId）
    [newOpaqueId(), email, displayNameFromEmail(email), at],
  );
  const party = await tx.query<{ id: string; display_name: string }>(
    'SELECT id, display_name FROM control.parties WHERE email = $1',
    [email],
  );
  const partyId = party.rows[0].id;

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO control.users (id, party_id, created_at) VALUES ($1, $2, $3)
     ON CONFLICT (party_id) DO NOTHING RETURNING id`,
    [newUlid(), partyId, at],
  );
  const created = inserted.rows.length > 0;
  const userId = created
    ? inserted.rows[0].id
    : (await tx.query<{ id: string }>('SELECT id FROM control.users WHERE party_id = $1', [partyId])).rows[0].id;
  return { account: { userId, partyId, displayName: party.rows[0].display_name }, created };
}

/**
 * 通過驗證碼的 email 找或建帳號。帳號第一次建立時，補上環境變數指定的成員資格。
 * 帳號的建立交給 createAccount。沒有任何成員資格的帳號照樣建立，session 的身分為空，建組織的流程由 MIL-106 接手。
 * 只有登入流程、營運者的種子帳號與測試工具（test-accounts.ts）呼叫它（營運者的環境變數由 #400、#414 處理）。其他地方呼叫 createAccount。
 */
export async function provisionAccount(
  tx: ControlTx,
  input: { email: string; now: Date; env: Readonly<Record<string, string | undefined>> },
): Promise<Account> {
  const { email, now, env } = input;
  // 只有帳號第一次建立時才補環境變數指定的成員資格。之後 admin 把這個帳號移出組織是有效的，
  // 不得在下次登入時又被加回來（ADR-0022 決議 2）。所以 SEED_OWNER_EMAIL 的帳號必須在第一次登入前建好
  const { account, created } = await createAccount(tx, { email, now });
  if (created) await grantBootstrapMemberships(tx, account.userId, bootstrapGrants(email, env), now);
  return account;
}

async function grantBootstrapMemberships(tx: ControlTx, userId: string, grants: BootstrapGrant[], now: Date): Promise<void> {
  for (const grant of grants) {
    let orgId = grant.orgId;
    if (orgId === null) {
      orgId = newUlid();
      await tx.query('INSERT INTO control.orgs (id, name, created_at) VALUES ($1, $2, $3)', [orgId, SEED_OWNER_ORG_NAME, now.toISOString()]);
    }
    await tx.query(
      `INSERT INTO control.org_memberships (id, org_id, user_id, role, created_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id, user_id) DO NOTHING`,
      [newUlid(), orgId, userId, grant.role, now.toISOString()],
    );
  }
}

/**
 * 明確建立 SEED_OWNER_EMAIL 指定的帳號，替它建一個組織並當 admin。部署時在第一次登入前執行（npm run db:seed-owner）。
 * 能重複執行：帳號已存在時沿用，不補成員資格，admin 移除成員的結果不會被蓋回來。
 * 營運者（PLATFORM_OPERATOR_EMAILS）不在這裡處理，由 #400、#414 處理。
 */
export async function ensureSeedOwnerAccounts(
  tx: ControlTx,
  input: { now: Date; env: Readonly<Record<string, string | undefined>> },
): Promise<{ email: string; created: boolean }[]> {
  const results: { email: string; created: boolean }[] = [];
  for (const email of seedOwnerEmails(input.env)) {
    const { account, created } = await createAccount(tx, { email, now: input.now });
    if (created) await grantBootstrapMemberships(tx, account.userId, seedOwnerGrants(), input.now);
    results.push({ email, created });
  }
  return results;
}

/** session 記下的目前身分。null 代表帳號還沒有任何可用身分。 */
export type SessionIdentity = { kind: 'org'; orgId: string } | { kind: 'party' } | { kind: 'operator' } | null;

/**
 * 外部事實的接點。測試可以注入替身，正式環境用 defaultIdentityFacts。
 * 承租人身分要有案件成員關係才成立（ADR-0022 決議 6）：party 是任何案件的有效承租人（lessee）或共同承租人（co_lessee）。
 */
export interface IdentityFacts {
  partyHasCaseMembership(tx: ControlTx, partyId: string): Promise<boolean>;
}

/**
 * 登入時的交易是 control 脈絡，讀不到 org.case_members，所以經定義者函式 org.party_has_tenant_membership 查。
 * 它跨組織讀成員表，只回 boolean。呼叫端必須在驗證碼通過之後才呼叫，否則回應差異會洩漏 email 有沒有案件（P0-21 AC6）。
 * listIdentityOptions 與 recheckMembership 都在驗證碼通過、或 session 已建立之後才用它。
 */
export const defaultIdentityFacts: IdentityFacts = {
  async partyHasCaseMembership(tx, partyId) {
    const { rows } = await tx.query<{ ok: boolean }>('SELECT org.party_has_tenant_membership($1) AS ok', [partyId]);
    return rows[0]?.ok === true;
  },
};

/** 切換器的一個選項。identity 是寫進 session 的值，其餘是顯示用。 */
export interface IdentityOption {
  identity: NonNullable<SessionIdentity>;
  /** 屋主組織、執業主體組織、承租人、平台營運者。 */
  kind: 'owner' | 'practice' | 'party' | 'operator';
  /** 組織名稱，或「承租人」「平台營運者」。 */
  label: string;
}

export const PARTY_IDENTITY_LABEL = '承租人';
export const OPERATOR_IDENTITY_LABEL = '平台營運者';

/**
 * 帳號目前可用的身分，依序：屋主與執業主體組織（先加入的在前）、承租人、平台營運者。
 * 平台組織的成員是 operator，不是 org（ADR-0022 決議 6）。第一個就是登入後的預設身分。
 * 切換器只列這裡回傳的選項，所以沒有的身分不會出現（MIL-106）。
 */
export async function listIdentityOptions(
  tx: ControlTx,
  account: Pick<Account, 'userId' | 'partyId'>,
  facts: IdentityFacts = defaultIdentityFacts,
): Promise<IdentityOption[]> {
  const { rows } = await tx.query<{ org_id: string; is_platform: boolean; name: string }>(
    `SELECT m.org_id, o.is_platform, o.name
       FROM control.org_memberships m JOIN control.orgs o ON o.id = m.org_id
      WHERE m.user_id = $1 ORDER BY m.created_at, m.id`,
    [account.userId],
  );
  const practiceOrgs = await memberPracticeOrgs(tx, account.userId);
  const options: IdentityOption[] = rows
    .filter((r) => !r.is_platform)
    .map((r) => ({
      identity: { kind: 'org' as const, orgId: r.org_id },
      kind: practiceOrgs.has(r.org_id) ? ('practice' as const) : ('owner' as const),
      label: r.name,
    }));
  if (await facts.partyHasCaseMembership(tx, account.partyId)) {
    options.push({ identity: { kind: 'party' }, kind: 'party', label: PARTY_IDENTITY_LABEL });
  }
  if (rows.some((r) => r.is_platform)) {
    options.push({ identity: { kind: 'operator' }, kind: 'operator', label: OPERATOR_IDENTITY_LABEL });
  }
  return options;
}

export async function listIdentities(
  tx: ControlTx,
  account: Pick<Account, 'userId' | 'partyId'>,
  facts: IdentityFacts = defaultIdentityFacts,
): Promise<NonNullable<SessionIdentity>[]> {
  return (await listIdentityOptions(tx, account, facts)).map((o) => o.identity);
}

/** 帳號所屬的組織中有執業主體的（`registry.member_practice_orgs`，#855 丙段）。 */
export async function memberPracticeOrgs(tx: ControlTx, userId: string): Promise<Set<string>> {
  const { rows } = await tx.query<{ org_id: string }>('SELECT registry.member_practice_orgs($1) AS org_id', [userId]);
  return new Set(rows.map((r) => r.org_id));
}

/** 兩個身分是不是同一個。 */
export function sameIdentity(a: SessionIdentity, b: SessionIdentity): boolean {
  if (!a || !b) return a === b;
  return a.kind === b.kind && (a.kind !== 'org' || (b.kind === 'org' && a.orgId === b.orgId));
}
