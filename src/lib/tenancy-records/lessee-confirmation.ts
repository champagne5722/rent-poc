// 多位承租人的確認判定（MIL-135，事實檔 F4）。純函式，沒有 I/O。
// 承租人與共同承租人全部確認，點交紀錄才算確認完成。平台不替任何一位承租人確認。
// 誰是承租人（案件目前有效的 lessee 與 co_lessee）、誰已確認，由呼叫端的 repository 查出後傳入。

import { decideHandoverRecordTransition, type HandoverRecordState } from './handover-record';

export interface LesseeConfirmationProgress {
  /** 必須確認的人都已確認。必須確認的人數是 0 時不算完成。 */
  complete: boolean;
  /** 還沒確認的人，依傳入順序。 */
  pendingPartyIds: string[];
  /** 已確認而且仍是必須確認的人數。已離開案件的人不計入。 */
  confirmedCount: number;
  requiredCount: number;
}

/** 必須確認的人與已確認的人。重複的 ID 只算一次，已離開案件的人的確認不計入。 */
export function lesseeConfirmationProgress(
  requiredPartyIds: readonly string[],
  confirmedPartyIds: readonly string[],
): LesseeConfirmationProgress {
  const required = [...new Set(requiredPartyIds)];
  const confirmed = new Set(confirmedPartyIds);
  const pendingPartyIds = required.filter((id) => !confirmed.has(id));
  return {
    complete: required.length > 0 && pendingPartyIds.length === 0,
    pendingPartyIds,
    confirmedCount: required.length - pendingPartyIds.length,
    requiredCount: required.length,
  };
}

export type LesseeConfirmationRejection =
  /** 紀錄不在待承租人確認（草稿或已確認）。 */
  | 'invalid_transition'
  /** 呼叫者不是案件目前有效的承租人或共同承租人。 */
  | 'not_a_lessee';

export type LesseeConfirmationDecision =
  | {
      ok: true;
      /** 呼叫者已經確認過。這次不新增確認列，只重新判定是否完成。 */
      alreadyConfirmed: boolean;
      /** 這次之後，紀錄應有的狀態。全部確認才是 confirmed。 */
      state: HandoverRecordState;
      progress: LesseeConfirmationProgress;
    }
  | { ok: false; reason: LesseeConfirmationRejection };

/**
 * 一位承租人按下確認。紀錄必須在待承租人確認。
 * 呼叫者必須在 requiredPartyIds 內。重複確認不報錯：已經確認的人再按一次，結果與第一次相同，
 * 而且讓「其他承租人已離開案件、剩下的人都已確認」這種情形能完成。
 */
export function decideLesseeConfirmation(input: {
  state: HandoverRecordState;
  actorPartyId: string;
  requiredPartyIds: readonly string[];
  confirmedPartyIds: readonly string[];
}): LesseeConfirmationDecision {
  const transition = decideHandoverRecordTransition(input.state, { type: 'lessee_confirm' });
  if (!transition.ok) return { ok: false, reason: 'invalid_transition' };
  if (!input.requiredPartyIds.includes(input.actorPartyId)) return { ok: false, reason: 'not_a_lessee' };
  const progress = lesseeConfirmationProgress(input.requiredPartyIds, [...input.confirmedPartyIds, input.actorPartyId]);
  return {
    ok: true,
    alreadyConfirmed: input.confirmedPartyIds.includes(input.actorPartyId),
    state: progress.complete ? transition.state : input.state,
    progress,
  };
}
