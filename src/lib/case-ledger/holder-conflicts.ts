import { DEPOSIT_HOLDER_MESSAGE_KEYS, evaluateHolderRule, type HolderKind, type HolderRuleAction } from '../deposit-rules';
import { loadHolderRules } from '../payment-accounts';
import type { BusinessType, StatutoryCaseKind } from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { getDepositBalance, toMoney } from './reads';

// 押金持有人與押金帳戶規則的衝突（ADR-0050 決議 10，MIL-123）。
// 社宅旗標改為「是」之後，既有的押金分錄不變，畫面列出「押金現在放在哪個持有人的帳戶，規則怎麼看」。
// 只讀鏡像帳與規則表，不寫任何資料。規則文字待法務確認（MIL-62），這裡只回訊息鍵。
//
// 持有人的判定：每筆分錄若同時動到 `liability.deposit.{case}` 與一個收款帳戶 `asset.bank.{id}`，
// 押金負債的增減就記在那個帳戶上。收款記正，返還與沖銷記負。扣抵不經收款帳戶，不計入。
// 所以「收取金額」是 收取 − 返還 − 沖銷，是押金曾經進入該帳戶的淨額，不是押金的現餘額。
// 案件的押金現餘額為 0 時，押金已不在任何人手上，不列衝突。
//
// 換手之後（#1594，ADR-0124）：押金收在哪個帳戶是收款當時的事實，不因為換了經手方而改變。
// - 今天的經手方自己登錄的帳戶：照今天的經手規則（coalesce(handled_as, business_type)）。
// - 前一手登錄的帳戶：照簽約當時的業務類型（business_type）。代管業者持有的押金原本會警告或阻擋，
//   案件交給屋主之後照自管規則重算會落到放行，屋主就看不出押金還在業者手上。這種列一律是 warn，
//   訊息鍵是 warnHeldByPreviousHandler，規則編號留原本命中的那一列。
// 押金移轉的分錄與交還清單不在這裡（#1557、#1595、#1761）。

export interface HolderConflict {
  paymentAccountId: string;
  accountName: string;
  holderKind: HolderKind;
  /** 這個帳戶收取押金的淨額（收取減返還與沖銷），整數元。 */
  collectedAmount: number;
  action: Exclude<HolderRuleAction, 'allow'>;
  ruleId: string | null;
  ruleVersion: number | null;
  /** 警告或阻擋的訊息鍵。文字由介面層提供。 */
  messageKey: string | null;
}

interface CaseFacts {
  case_kind: StatutoryCaseKind;
  /** 今天照哪一種規則經手。 */
  business_type: BusinessType | null;
  /** 簽約當時的業務類型。 */
  signed_business_type: BusinessType | null;
  social_housing: boolean;
}

interface AccountRow {
  payment_account_id: string;
  name: string;
  holder_kind: HolderKind;
  collected: string;
  /** 這個帳戶是不是今天的經手方登錄的（org.account_of_case_handler，0570）。沒有換過手的案件一律是 true。 */
  of_handler: boolean;
}

/**
 * 列出案件現在押金所在的收款帳戶中，規則不是 allow 的那些。
 * 委託範圍是否含押金，目前沒有資料來源（MIL-116、MIL-119 接線後才有），一律當 false：
 * 一般代管案件由代管業者持有時得 warn_fix_mandate，社宅代管案件不受影響（block 與此條件無關）。
 */
export async function listHolderConflicts(tx: OrgTx, caseId: string): Promise<HolderConflict[]> {
  const facts = await tx.query<CaseFacts>(`SELECT case_kind, coalesce(handled_as, business_type) AS business_type, business_type AS signed_business_type, social_housing
       FROM org.cases WHERE id = $1 AND case_kind <> 'management'`, [caseId]);
  const caseFacts = facts.rows[0];
  // 業務類型 NULL 的包租案件與轉租案件照案件種類評估，不略過（MIL-203）。資料不一致時規則引擎回 warn，不放行
  if (!caseFacts) return [];
  if ((await getDepositBalance(tx, caseId)) <= 0) return [];

  const { rows } = await tx.query<AccountRow>(
    `SELECT a.id AS payment_account_id, a.name, a.holder_kind, per_account.collected::text AS collected,
            org.account_of_case_handler(a.id, $1) AS of_handler
       FROM (
         SELECT substr(bank.account, length('asset.bank.') + 1) AS payment_account_id,
                sum(dep.credit - dep.debit) AS collected
           FROM org.ledger_entries dep
           JOIN org.ledger_entries bank
             ON bank.org_id = dep.org_id AND bank.journal_id = dep.journal_id AND bank.account LIKE 'asset.bank.%'
          WHERE dep.case_id = $1 AND dep.account = 'liability.deposit.' || $1
          GROUP BY 1
       ) per_account
       JOIN org.payment_accounts a ON a.id = per_account.payment_account_id
      WHERE per_account.collected > 0
      ORDER BY a.id`,
    [caseId],
  );

  const rules = await loadHolderRules(tx);
  const conflicts: HolderConflict[] = [];
  for (const row of rows) {
    const evaluation = evaluateHolderRule(rules, {
      caseKind: caseFacts.case_kind,
      businessType: row.of_handler ? caseFacts.business_type : caseFacts.signed_business_type,
      socialHousing: caseFacts.social_housing,
      holderKind: row.holder_kind,
      mandateIncludesDeposit: false,
    });
    if (evaluation.action === 'allow') continue;
    conflicts.push({
      paymentAccountId: row.payment_account_id,
      accountName: row.name,
      holderKind: row.holder_kind,
      collectedAmount: toMoney(row.collected),
      // 前一手的帳戶：事實是「還沒交回」，不是要今天的經手方修委託或停止收款
      action: row.of_handler ? evaluation.action : 'warn',
      ruleId: evaluation.ruleId,
      ruleVersion: evaluation.ruleVersion,
      messageKey: row.of_handler ? evaluation.messageKey : DEPOSIT_HOLDER_MESSAGE_KEYS.warnHeldByPreviousHandler,
    });
  }
  return conflicts;
}
