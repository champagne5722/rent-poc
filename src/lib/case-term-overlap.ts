// 期間重疊的說明（#1605，規格 #1585「期間重疊」）。純檔：沒有資料庫。
//
// 送簽前檢查（registry.case_term_overlap）與資料庫擋下（守衛的 DETAIL）給同一種內容，都用 termOverlapRefusal 組成同一句說明。
// 說明不寫對方是誰：資料庫給的內容就沒有案件編號、組織與當事人。

/** 這一段期間和已經佔著期間的案件重疊。欄位由 migration 0550 的 registry.term_overlap_detail 決定。 */
export type CaseTermOverlap = EntrustmentOverlap | MasterLeaseHoldover | LeaseOverlap;

/**
 * same_kind：同一個單位上同一種委託管理、包租或委託租賃。lease_master：同一個單位上租約與包租並存。
 * 說明用不到期間與單位，對方又可能是別的組織，所以資料庫不回傳。
 */
interface EntrustmentOverlap {
  /** 被擋下的這一件的案件種類。 */
  case_kind: 'lease' | 'master_lease' | 'management' | 'letting_mandate';
  rule: 'same_kind' | 'lease_master';
  holdover?: undefined;
}

/** 佔著期間的是哪一個單位。 */
interface OccupiedUnit {
  /** 佔著期間的是整戶還是分租單位，值和刊登的 blockedBy 相同（#1260）。 */
  occupied_by: 'whole_unit' | 'sublet_unit';
  /** 佔著期間的分租單位的房號，沒有房號時是單位後綴。整戶是 null。 */
  unit_label: string | null;
}

/**
 * 租賃與包租之間、包租與包租之間：期間沒有重疊，但原案件已到期或終止、房子還沒點交歸還（#1710，migration 0550）。
 * lease_master 時還沒歸還的是另一種案件，same_kind 時是另一件包租。
 */
interface MasterLeaseHoldover extends OccupiedUnit {
  case_kind: 'lease' | 'master_lease';
  rule: 'same_kind' | 'lease_master';
  start: string;
  end: null;
  holdover: true;
}

/** same_unit：同一個單位的兩份租約或兩份轉租。whole_sublet：整戶與分租單位的兩份租約或兩份轉租。 */
interface LeaseOverlap extends OccupiedUnit {
  case_kind: 'lease' | 'sublease';
  rule: 'same_unit' | 'whole_sublet';
  /** 重疊的那一段，YYYY-MM-DD，頭尾都含。兩邊都沒有迄日時 end 是 null。 */
  start: string;
  end: string | null;
  /** 期間沒有重疊，但原租約已到期或終止、房子還沒點交歸還（#1705，migration 0542）。這時 end 一律是 null。 */
  holdover?: true;
}

/** 擋下的說明與回應要帶的欄位。狀態碼一律是 409。 */
export interface TermOverlapRefusal {
  message: string;
  extra: { code: 'term_overlap'; blocked_by?: OccupiedUnit['occupied_by'] };
}

const occupantOf = (o: OccupiedUnit) => (o.occupied_by === 'whole_unit' ? '整戶' : `分租單位「${o.unit_label}」`);

/** 租賃與包租之間、包租與包租之間還沒歸還的說明。只依案件種類，不依對方是誰。 */
function masterLeaseHoldoverMessage(o: MasterLeaseHoldover): string {
  const heldByLease = o.rule === 'lease_master' && o.case_kind === 'master_lease';
  const [old, exits] = heldByLease ? ['原租約', '完成退租點交，或登錄催告後推進到結算中'] : ['原包租', '由業者完成退租點交，或登錄催告後推進到結算中，或期滿且沒有進行中的轉租時由屋主結束此案件'];
  const action = o.case_kind === 'lease' ? '再租給別人' : heldByLease ? '包租給業者' : '再包租給別家業者';
  return `這個物件的${occupantOf(o)}，${old}已到期或終止，房子還沒點交歸還，不能${action}。${old}${exits}，才能送簽`;
}

const isLeaseOverlap = (o: CaseTermOverlap): o is LeaseOverlap => o.rule === 'same_unit' || o.rule === 'whole_sublet';

export function termOverlapRefusal(o: CaseTermOverlap): TermOverlapRefusal {
  const code = 'term_overlap';
  if (isLeaseOverlap(o)) {
    const who = occupantOf(o);
    if (o.holdover) {
      // 最後一句對誰都寫，不看承租人是不是同一位：只對同一位寫，就等於說出原承租人是誰
      const lease = o.case_kind === 'sublease' ? '原轉租' : '原租約';
      return {
        message: `這個物件的${who}，${lease}已到期或終止，房子還沒點交歸還，不能再簽給別人。${lease}完成退租點交，或登錄催告後推進到結算中，才能送簽。同一位承租人續約而換了 Email 時，請先在${lease}的案件更正 Email`,
        extra: { code, blocked_by: o.occupied_by },
      };
    }
    const period = o.end === null ? `${o.start} 起` : `${o.start} 到 ${o.end} `;
    return {
      message: `這個物件的${who}在 ${period}已經有${o.case_kind === 'sublease' ? '轉租' : '租約'}，期間不得重疊`,
      extra: { code, blocked_by: o.occupied_by },
    };
  }
  if (o.holdover) return { message: masterLeaseHoldoverMessage(o), extra: { code, blocked_by: o.occupied_by } };
  return {
    message:
      o.case_kind === 'lease'
        ? '這個租賃單位在這段期間已經有包租，租約與包租的期間不得並存，請調整期間'
        : '這個租賃單位在這段期間已經有同一種委託或包租，或有租約與包租並存，請調整期間',
    extra: { code },
  };
}

/** 資料庫因為期間重疊擋下時的錯誤（23P01，約束名稱 case_terms_ 開頭）轉成同一句說明。其他錯誤回 null。 */
export function termOverlapRefusalOf(error: unknown): TermOverlapRefusal | null {
  if (!(error instanceof Error)) return null;
  const { code, constraint, detail } = error as Error & { code?: string; constraint?: string; detail?: string };
  if (code !== '23P01' || !constraint?.startsWith('case_terms_') || !detail) return null;
  return termOverlapRefusal(JSON.parse(detail) as CaseTermOverlap);
}
