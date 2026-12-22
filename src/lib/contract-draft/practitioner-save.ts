import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';

// 草稿的執業人員指派什麼時候存（#1282）。PUT /api/contracts/[id]/practitioners 整批取代，後端不接受選到一半的席位，
// 所以每個要選人的席位都選完才送；經紀人由別的組織指派，後端也不收，不送。純函式，沒有 I/O。

/** 要送出的整批指派。有席位還沒選完、或沒有要選人的席位時回 null。 */
export function assignmentsToSave(options: SeatOptions, assignments: readonly PractitionerAssignmentInput[]): PractitionerAssignmentInput[] | null {
  if (!options.available) return null;
  const seats = options.seats.filter((seat) => !seat.external);
  if (seats.length === 0) return null;
  const out: PractitionerAssignmentInput[] = [];
  for (const seat of seats) {
    const a = assignments.find((x) => x.slot === seat.ruleId);
    if (!a || !a.entityId || !a.practitionerId) return null;
    if (seat.partyRole && !a.partySignerId) return null;
    out.push(a);
  }
  return out;
}
