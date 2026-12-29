import { appendAudit } from '../audit';
import type { HolderKind } from '../deposit-rules';
import { isUlid, newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { isHolderCandidate } from './holder-candidates';
import type { PaymentAccountInput } from './input';

// 收款帳戶的 repository（MIL-118，ADR-0014 決議 9、10，ADR-0050 決議 9）。
// 寫法照 properties：第一個參數是 OrgTx，org_id 取交易的 app.org_id，別的組織的列與不存在的列沒有差別。
//
// - 只存遮罩識別（銀行代碼、帳號末四碼）。account_kind 是內部識別字，不出現在回傳值：
//   介面只需要知道「是不是現金收取」，所以回傳 isCash。
// - 持有人的 party：請求帶 holderPartyId（來自持有人選單），沒帶時 lessor、owner、manager 用呼叫端給的預設值
//   （route 取目前登入者），other 沒有 party，以姓名識別。
//   新寫入的 party 必須在本組織的成員或案件成員清單內（holder-candidates），不在時回 holder_not_allowed，
//   不存在的 party 與別的組織的 party 回應相同。資料庫另有 holder_party_id 到 control.parties 的外鍵。
// - 持有人的姓名：有 party 的不存在帳戶裡，讀取時問 org.org_party_name，和持有人選單同一個來源（migration 0611）。
//   只有 other 的姓名存在 holder_name，是這個組織自己打的。
// - 每位持有人一個現金收取帳戶：登錄與修改時，同交易補上持有人缺的那一個。
// - 有分錄引用後，持有人與遮罩識別不得修改。這裡先檢查回 locked，資料庫觸發器是最後一道防線。
//   案件換手後，前一手看不到分錄，換手時的鎖定記在 locked_at_handover（#1593，migration 0532）。
// - 帳戶記下由哪個組織登錄。清單、修改、停用與「一位持有人一個現金收取」只看呼叫的組織自己登錄的。

interface Row {
  id: string;
  name: string;
  holder_kind: HolderKind;
  holder_party_id: string | null;
  holder_name: string;
  account_kind: 'general' | 'cash';
  bank_code: string | null;
  account_last4: string | null;
  created_at: Date;
  deactivated_at: Date | null;
  locked: boolean;
}

export interface PaymentAccount {
  id: string;
  name: string;
  holderKind: HolderKind;
  holderPartyId: string | null;
  /** 顯示用。持有人是承租人或共同承租人、主辦組織還沒填姓名時是空字串，畫面顯示「未填姓名」。 */
  holderName: string;
  /** 現金收取。介面標示「現金收取」，沒有銀行欄位。 */
  isCash: boolean;
  bankCode: string | null;
  accountLast4: string | null;
  active: boolean;
  /** 已有分錄引用：持有人與遮罩識別不得修改，要改請停用並新增。 */
  locked: boolean;
  createdAt: string;
}

/** 呼叫的組織自己登錄的帳戶。案件換過手時，呼叫的組織是現在的經手方（app.actor_org_id）。 */
const OWN_ACCOUNT = `COALESCE(registered_by_org_id, org_id) = COALESCE(nullif(current_setting('app.actor_org_id', true), ''), org_id)`;

// locked 的子查詢走 ledger_entries (org_id, account) 索引。RLS 讓它只看得到本組織的分錄
const SELECT_ACCOUNTS = `
  SELECT a.id, a.name, a.holder_kind, a.holder_party_id,
         CASE WHEN a.holder_party_id IS NULL THEN a.holder_name ELSE org.org_party_name(a.holder_party_id) END AS holder_name, a.account_kind, a.bank_code,
         a.account_last4, a.created_at, a.deactivated_at,
         a.locked_at_handover
           OR EXISTS (SELECT 1 FROM org.ledger_entries e WHERE e.org_id = a.org_id AND e.account = 'asset.bank.' || a.id) AS locked
    FROM org.payment_accounts a`;

function toAccount(row: Row): PaymentAccount {
  return {
    id: row.id,
    name: row.name,
    holderKind: row.holder_kind,
    holderPartyId: row.holder_party_id,
    holderName: row.holder_name,
    isCash: row.account_kind === 'cash',
    bankCode: row.bank_code,
    accountLast4: row.account_last4,
    active: row.deactivated_at === null,
    locked: row.locked,
    createdAt: row.created_at.toISOString(),
  };
}

/** 新的在前，含已停用的。ULID 隨時間遞增，所以 id DESC 就是建立時間由新到舊。 */
export async function listPaymentAccounts(tx: OrgTx): Promise<PaymentAccount[]> {
  const { rows } = await tx.query<Row>(`${SELECT_ACCOUNTS} WHERE ${OWN_ACCOUNT} ORDER BY a.id DESC`);
  return rows.map(toAccount);
}

export async function getPaymentAccount(tx: OrgTx, id: string): Promise<PaymentAccount | null> {
  const { rows } = await tx.query<Row>(`${SELECT_ACCOUNTS} WHERE a.id = $1`, [id]);
  return rows[0] ? toAccount(rows[0]) : null;
}

/** 持有人。以種類加 party 識別，other 沒有 party，改以姓名識別。有 party 時不帶姓名（name 是 null）。 */
interface Holder {
  kind: HolderKind;
  partyId: string | null;
  name: string | null;
}

const holderOf = (input: PaymentAccountInput, partyId: string | null): Holder => ({
  kind: input.holderKind,
  partyId,
  name: partyId === null ? (input.holderName ?? null) : null,
});

/** 持有人 party：other 一律沒有，其餘必須有。 */
function resolveParty(kind: HolderKind, partyId: string | null | undefined): string | null | 'missing' {
  if (kind === 'other') return null;
  return partyId ? partyId : 'missing';
}

/** 稽核 payload 與介面用的收款方式，與 account_kind 的對應只在這裡。 */
const methodOf = (accountKind: 'general' | 'cash'): 'bank' | 'cash' => (accountKind === 'cash' ? 'cash' : 'bank');

/**
 * 同一位持有人現有的啟用中現金收取帳戶。
 * 持有人鍵的運算式要與 payment_accounts_one_cash_per_holder 唯一索引相同，改一邊要改另一邊。
 */
async function activeCashAccountId(tx: OrgTx, holder: Holder): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM org.payment_accounts
      WHERE ${OWN_ACCOUNT} AND account_kind = 'cash' AND deactivated_at IS NULL AND holder_kind = $1
        AND COALESCE(holder_party_id, 'name:' || holder_name) = COALESCE($2::text, 'name:' || $3::text)`,
    [holder.kind, holder.partyId, holder.name],
  );
  return rows[0]?.id ?? null;
}

async function insertAccount(
  tx: OrgTx,
  fields: { name: string; holder: Holder; cash: boolean; bankCode: string | null; accountLast4: string | null },
): Promise<string> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.payment_accounts
       (id, org_id, name, holder_kind, holder_party_id, holder_name, account_kind, bank_code, account_last4)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8)`,
    [id, fields.name, fields.holder.kind, fields.holder.partyId, fields.holder.name, fields.cash ? 'cash' : 'general', fields.bankCode, fields.accountLast4],
  );
  await appendAudit(tx, {
    action: 'payment_account.register',
    object: { type: 'payment_account', id },
    // 不放姓名與銀行識別：canonical 寫入後刪不掉（ADR-0019 決議 5）
    payload: { holder_kind: fields.holder.kind, method: methodOf(fields.cash ? 'cash' : 'general') },
  });
  return id;
}

/** 持有人沒有啟用中的現金收取帳戶時補一個。回傳新帳戶 ID，已經有則回 null。 */
async function ensureCashAccount(tx: OrgTx, holder: Holder): Promise<string | null> {
  if (await activeCashAccountId(tx, holder)) return null;
  const name = holder.name ?? (await tx.query<{ name: string }>('SELECT org.org_party_name($1) AS name', [holder.partyId])).rows[0].name;
  return insertAccount(tx, {
    // 名稱上限 60 字，持有人名稱最長 60 字，所以截短再加後綴。沒有姓名時只有「現金收取」（同 migration 0611）
    name: `${name.slice(0, 50)} 現金收取`.trim(),
    holder,
    cash: true,
    bankCode: null,
    accountLast4: null,
  });
}

export type RegisterResult =
  | { ok: true; id: string; /** 同交易補上的現金收取帳戶。持有人本來就有則為 null。 */ cashAccountId: string | null }
  | { ok: false; error: 'cash_exists' | 'holder_party_required' | 'holder_not_allowed' };

/**
 * 登錄收款帳戶。登錄銀行帳戶時，同交易為持有人補現金收取帳戶（ADR-0050 決議 9）。
 * 明確登錄現金收取而持有人已有時回 cash_exists。
 * 持有人的 party 取 input.holderPartyId，沒有時用 defaultPartyId。兩者都要在持有人候選清單內，否則回 holder_not_allowed。
 */
export async function registerPaymentAccount(
  tx: OrgTx,
  input: PaymentAccountInput,
  defaultPartyId: string | null,
): Promise<RegisterResult> {
  const party = resolveParty(input.holderKind, input.holderPartyId ?? defaultPartyId);
  if (party === 'missing') return { ok: false, error: 'holder_party_required' };
  if (party !== null && !(await isHolderCandidate(tx, party))) return { ok: false, error: 'holder_not_allowed' };

  const cash = input.method === 'cash';
  const holder = holderOf(input, party);
  if (cash && (await activeCashAccountId(tx, holder))) {
    return { ok: false, error: 'cash_exists' };
  }
  const id = await insertAccount(tx, {
    name: input.name,
    holder,
    cash,
    bankCode: input.bankCode,
    accountLast4: input.accountLast4,
  });
  const cashAccountId = cash ? null : await ensureCashAccount(tx, holder);
  return { ok: true, id, cashAccountId };
}

export type UpdateResult =
  | { ok: true }
  | { ok: false; error: 'not_found' | 'inactive' | 'locked' | 'method_change' | 'cash_exists' | 'holder_party_required' | 'holder_not_allowed' };

/**
 * 修改收款帳戶。有分錄引用後，持有人與遮罩識別不得改，只能改名稱，回 locked。
 * 持有人的 party：請求有帶（input.holderPartyId）就用請求的，沒帶就沿用原值，不被目前登入者蓋掉：
 * 非建立者只改名稱時，持有人不能變。fallbackPartyId 只在原本沒有 party（other）、改成其他種類時使用。
 * party 與原值不同時，必須在持有人候選清單內，否則回 holder_not_allowed（先於 locked 檢查）。
 * 沿用原值時不重新檢查：持有人離開組織後，帳戶仍能改名稱。
 */
export async function updatePaymentAccount(
  tx: OrgTx,
  id: string,
  input: PaymentAccountInput,
  fallbackPartyId: string | null = null,
): Promise<UpdateResult> {
  // 鎖住這一列再讀：兩個修改重疊時，後到的看到的是前一個提交後的值
  const { rows } = await tx.query<Row>(`${SELECT_ACCOUNTS} WHERE a.id = $1 AND ${OWN_ACCOUNT} FOR UPDATE OF a`, [id]);
  if (!rows[0]) return { ok: false, error: 'not_found' };
  const before = rows[0];
  if (before.deactivated_at !== null) return { ok: false, error: 'inactive' };
  if ((input.method === 'cash') !== (before.account_kind === 'cash')) return { ok: false, error: 'method_change' };

  const party = resolveParty(input.holderKind, input.holderPartyId ?? before.holder_party_id ?? fallbackPartyId);
  if (party === 'missing') return { ok: false, error: 'holder_party_required' };
  if (party !== null && party !== before.holder_party_id && !(await isHolderCandidate(tx, party))) {
    return { ok: false, error: 'holder_not_allowed' };
  }

  const holder = holderOf(input, party);
  const nameBefore = before.holder_party_id === null ? before.holder_name : null;
  const holderChanged = holder.kind !== before.holder_kind || holder.name !== nameBefore || party !== before.holder_party_id;
  const maskChanged = input.bankCode !== before.bank_code || input.accountLast4 !== before.account_last4;
  if ((holderChanged || maskChanged) && before.locked) return { ok: false, error: 'locked' };

  if (holderChanged && before.account_kind === 'cash') {
    const existing = await activeCashAccountId(tx, holder);
    if (existing && existing !== id) return { ok: false, error: 'cash_exists' };
  }

  // 只列被改的欄位名稱，不含值
  const changed = (
    [
      ['name', input.name, before.name],
      ['holder_kind', input.holderKind, before.holder_kind],
      ['holder_party_id', party, before.holder_party_id],
      ['holder_name', holder.name, nameBefore],
      ['bank_code', input.bankCode, before.bank_code],
      ['account_last4', input.accountLast4, before.account_last4],
    ] as const
  )
    .filter(([, next, current]) => next !== current)
    .map(([field]) => field);

  if (changed.length === 0) return { ok: true };

  await tx.query(
    `UPDATE org.payment_accounts
        SET name = $2, holder_kind = $3, holder_party_id = $4, holder_name = $5, bank_code = $6, account_last4 = $7
      WHERE id = $1`,
    [id, input.name, holder.kind, party, holder.name, input.bankCode, input.accountLast4],
  );
  if (holderChanged && before.account_kind !== 'cash') await ensureCashAccount(tx, holder);
  await appendAudit(tx, { action: 'payment_account.update', object: { type: 'payment_account', id }, payload: { changed } });
  return { ok: true };
}

export type DeactivateResult = { ok: true } | { ok: false; error: 'not_found' | 'already_inactive' };

/** 停用。有分錄引用的帳戶也能停用。停用是單向的，不能重新啟用。 */
export async function deactivatePaymentAccount(tx: OrgTx, id: string): Promise<DeactivateResult> {
  const { rows } = await tx.query<{ deactivated_at: Date | null; holder_kind: HolderKind; account_kind: 'general' | 'cash' }>(
    `SELECT deactivated_at, holder_kind, account_kind FROM org.payment_accounts WHERE id = $1 AND ${OWN_ACCOUNT} FOR UPDATE`,
    [id],
  );
  if (!rows[0]) return { ok: false, error: 'not_found' };
  if (rows[0].deactivated_at !== null) return { ok: false, error: 'already_inactive' };
  await tx.query('UPDATE org.payment_accounts SET deactivated_at = now() WHERE id = $1', [id]);
  await appendAudit(tx, {
    action: 'payment_account.deactivate',
    object: { type: 'payment_account', id },
    payload: { holder_kind: rows[0].holder_kind, method: methodOf(rows[0].account_kind) },
  });
  return { ok: true };
}

export type AssertAccountsResult = { ok: true } | { ok: false; notFound: string[]; inactive: string[] };

/**
 * 檢查收款帳戶都屬於本組織（MIL-117 留下的「asset.bank.{id} 屬於本組織」）。
 * 鏡像帳的科目編碼只檢查格式，業務函式（MIL-125 的 confirmReceipt）寫分錄前呼叫這個。
 * 別的組織的帳戶與不存在的帳戶一律算 notFound，不洩漏它屬於誰。
 * 已停用的帳戶預設不通過：停用後不得再收款。沖銷舊分錄時帳戶可能已停用，傳 allowInactive。
 * 帳戶列加共享鎖（FOR SHARE）直到交易結束：同時要改持有人或停用的交易（FOR UPDATE）會等這筆分錄提交，
 * 等到時觸發器才看得到新的分錄，持有人鎖定不會因為競態失效。所以呼叫端必須在寫分錄的同一個交易內呼叫。
 * 傳 `caseId` 時另外檢查這件案件能不能用：由今天的經手方登錄，或這件案件用過（org.account_usable_for_case）。不能用的當成不存在，不說原因（#1594）。
 */
export async function assertPaymentAccountsInOrg(
  tx: OrgTx,
  ids: readonly string[],
  options: { allowInactive?: boolean; caseId?: string } = {},
): Promise<AssertAccountsResult> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return { ok: true };
  const valid = unique.filter(isUlid);
  const found = new Map<string, boolean>();
  if (valid.length > 0) {
    // 依編號取鎖：兩個交易用到同樣的幾個帳戶時才不會互等（#1594）
    const { rows } = await tx.query<{ id: string; deactivated_at: Date | null; usable: boolean }>(
      `SELECT id, deactivated_at, $2::text IS NULL OR org.account_usable_for_case(id, $2) AS usable
         FROM org.payment_accounts WHERE id = ANY($1::text[]) ORDER BY id FOR SHARE`,
      [valid, options.caseId ?? null],
    );
    for (const row of rows) if (row.usable) found.set(row.id, row.deactivated_at === null);
  }
  const notFound = unique.filter((id) => !found.has(id));
  const inactive = options.allowInactive ? [] : unique.filter((id) => found.get(id) === false);
  return notFound.length === 0 && inactive.length === 0 ? { ok: true } : { ok: false, notFound, inactive };
}
