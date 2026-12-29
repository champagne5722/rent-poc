import type { DbContext, MemberContext, OperatorContext, OrgRole, PartyContext } from './pg/with-tx';

export type { OrgRole };

// 請求脈絡（ADR-0022 決議 7，MIL-80、MIL-103）。
// 型別與 toDbContext 在這裡，讀 session 的實作在 current-request-context.ts 與 auth/。
// 這個檔案只放純資料，讓規則可以直接測。

/**
 * 組織身分。組織沒有種類（#855 丙段，ADR-0111 決議 5、ADR-0093 決議 11）：同一個組織得同時持有資產，也替別人代管。
 * `hasPracticeEntity`：組織有執業主體（業者註冊時建立）。業者的功能看它，業別是否已驗證由各動作自己檢查。
 * 屋主的功能不看它：任何組織都能持有資產。同一件事兩邊都有可能時，依資料的關係判斷（例如申請的哪一方是自己）。
 * 平台組織的成員只以營運者身分運作，不會有組織身分。
 */
export type RequestContext =
  | { kind: 'org'; orgId: string; hasPracticeEntity: boolean; userId: string; partyId: string; role: OrgRole; requestId: string }
  | { kind: 'party'; userId: string; partyId: string; requestId: string }
  | { kind: 'operator'; userId: string; partyId: string; requestId: string };

/** Unauthenticated 的原因，供頁面決定導向哪裡。對外的訊息一律相同，不洩漏細節。 */
export type UnauthenticatedReason =
  | 'no_session' // 沒有 cookie，或 cookie 查不到 session
  | 'expired' // session 已到期
  | 'no_identity' // 登入了，但帳號還沒有任何可用身分（MIL-106 的建組織流程接手）
  | 'membership_lost' // 目前身分的成員資格已失效。查身分時發現的，session 已刪除並寫稽核；動資料的交易發現的（withTx），交易已回滾
  | 'role_changed'; // 動資料的交易發現角色和請求當下不同（withTx），交易已回滾。重新整理之後用新的角色再做

/**
 * 沒有登入，或成員資格失效。頁面導向登入，route 回 401。
 * 沒有人接住時由 Next 處理：`digest` 是 Next 自己的 unauthorized() 用的訊號，route 直接回 401（沒有本文），頁面改畫 src/app/unauthorized.tsx（導向登入）。
 * 請求做到一半也可能丟出它（withTx），所以不靠每個入口各自接住（議題 #1789，stale-membership-suite.ts 逐一走過全部入口）。
 */
export class Unauthenticated extends Error {
  readonly digest = 'NEXT_HTTP_ERROR_FALLBACK;401';
  readonly reason: UnauthenticatedReason;
  constructor(message = '尚未登入或沒有存取權', reason: UnauthenticatedReason = 'no_session') {
    super(message);
    this.name = 'Unauthenticated';
    this.reason = reason;
  }
}

/** 登入了，但不是組織身分（例如承租人、平台營運者）。route 回 403。 */
export class OrgContextRequired extends Error {
  constructor(message = '此操作需要組織身分') {
    super(message);
    this.name = 'OrgContextRequired';
  }
}

/** 平台營運者對目標組織做事時，呼叫端另外帶的資料（ADR-0022 決議 7）。 */
export interface OperatorTarget {
  orgId: string;
  ticketId: string;
}

/** 把請求脈絡轉成 withTx 的脈絡。operator 必須另外帶目標組織與工單號，空工單號由 withTx 拒絕。 */
/** 人員身分開交易要的四個欄位。示範資料這類沒有完整請求脈絡的呼叫端也用它。 */
export type OrgIdentity = Pick<Extract<RequestContext, { kind: 'org' }>, 'kind' | 'orgId' | 'partyId' | 'role'>;

/** 人員身分的交易脈絡。流程函式拿到的行為者（組織、當事人、請求當下的角色）用它開交易。 */
export const memberContext = (who: { orgId: string; partyId: string; role: OrgRole }): MemberContext => ({ kind: 'org', orgId: who.orgId, partyId: who.partyId, role: who.role });

export function toDbContext(rc: OrgIdentity): MemberContext;
export function toDbContext(rc: Extract<RequestContext, { kind: 'party' }>): PartyContext;
export function toDbContext(rc: Extract<RequestContext, { kind: 'operator' }>, target: OperatorTarget): OperatorContext;
export function toDbContext(rc: RequestContext, target?: OperatorTarget): DbContext;
export function toDbContext(rc: OrgIdentity | Exclude<RequestContext, { kind: 'org' }>, target?: OperatorTarget): DbContext {
  switch (rc.kind) {
    case 'org':
      return memberContext(rc);
    case 'party':
      return { kind: 'party', partyId: rc.partyId };
    case 'operator':
      if (!target) throw new Error('operator 脈絡必須另外帶目標組織與工單號');
      return { kind: 'operator', operatorId: rc.userId, orgId: target.orgId, ticketId: target.ticketId };
  }
}
