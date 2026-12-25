import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';

// 點交證明送簽時選專任管理人員（#1100，規格 #1028 R11）。純函式，沒有 I/O。
// 選單的狀態轉換與舊版 PractitionerAssignmentPanel 同一套規則：改選執業主體時，原本的人員與簽署人不再適用。

export const assignmentOf = (list: readonly PractitionerAssignmentInput[], ruleId: string): PractitionerAssignmentInput | undefined => list.find((a) => a.slot === ruleId);

const replaceSlot = (list: readonly PractitionerAssignmentInput[], next: PractitionerAssignmentInput): PractitionerAssignmentInput[] => [...list.filter((a) => a.slot !== next.slot), next];

export const pickEntity = (list: readonly PractitionerAssignmentInput[], ruleId: string, entityId: string): PractitionerAssignmentInput[] =>
  replaceSlot(list, { slot: ruleId, entityId, practitionerId: '', partySignerId: null });

export function pickPractitioner(list: readonly PractitionerAssignmentInput[], ruleId: string, practitionerId: string): PractitionerAssignmentInput[] {
  const current = assignmentOf(list, ruleId);
  return current ? replaceSlot(list, { ...current, practitionerId }) : [...list];
}

export function pickPartySigner(list: readonly PractitionerAssignmentInput[], ruleId: string, partySignerId: string): PractitionerAssignmentInput[] {
  const current = assignmentOf(list, ruleId);
  return current ? replaceSlot(list, { ...current, partySignerId }) : [...list];
}

/** 送簽時指派的專任管理人員。席位由規則表決定，所以不帶 slot。 */
export interface PractitionerChoice {
  entityId: string;
  practitionerId: string;
  partySignerId: string | null;
}

/** 選單的指派轉成 API 的 practitioner。還沒選到執業人員時是 null，伺服器沿用合約上的專任管理人員。 */
export function practitionerChoiceOf(assignments: readonly PractitionerAssignmentInput[]): PractitionerChoice | null {
  const picked = assignments.find((a) => a.entityId !== '' && a.practitionerId !== '');
  return picked ? { entityId: picked.entityId, practitionerId: picked.practitionerId, partySignerId: picked.partySignerId } : null;
}
