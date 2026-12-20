import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOption, SeatOptions } from '@/lib/practitioner-assignment/service';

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

/** 畫面上要選的席位。經紀人席位由經紀業者指派，這裡不列。 */
export const pickableSeats = (options: SeatOptions): SeatOption[] => (options.available ? options.seats.filter((s) => !s.external) : []);
