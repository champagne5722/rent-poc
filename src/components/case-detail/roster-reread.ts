import type { PropertyOwnershipRoster } from '@/lib/types';
import { loadRoster } from './co-owner-consent-api';

// 共有人同意區重讀所有權部（#1216）。純邏輯，畫面只套用結果。
// 三件事：名單內容有變時清掉勾選（姓名依列號配，舊勾選會掛到另一位共有人）；較晚回來的舊結果不得蓋掉新的；失敗要讓人看得出重試過。

export const ROSTER_CHANGED_NOTICE = '共有人名單已更新，請重新勾選涵蓋的共有人。';
export const ROSTER_RETRY_FAILED_TEXT = (attempts: number) => `已重新讀取 ${attempts} 次，仍然讀不到共有人名單。請再試一次。`;
export const ROSTER_RELOADING_TEXT = '重新讀取中';

type Row = PropertyOwnershipRoster['rows'][number];
const keyOf = (r: Row) => [r.row_no, r.holder_masked, r.share_num, r.share_den, r.share_presumed, r.is_mine].join('|');

/** 名單內容有沒有變：列號、姓名、應有部分與是不是自己，任一不同就算有變。 */
export function rosterChanged(before: PropertyOwnershipRoster, after: PropertyOwnershipRoster): boolean {
  return before.rows.map(keyOf).join('\n') !== after.rows.map(keyOf).join('\n');
}

export type RereadResult =
  | { kind: 'stale' }
  | { kind: 'failed' }
  | { kind: 'same'; roster: PropertyOwnershipRoster }
  | { kind: 'changed'; roster: PropertyOwnershipRoster };

/** 一個面板一個讀取器。每次讀取領一個號碼，回來時不是最新的號碼就是 stale。 */
export function createRosterReader(load: (propertyId: string) => Promise<PropertyOwnershipRoster | null> = loadRoster) {
  let latest = 0;
  return {
    async reread(propertyId: string, current: PropertyOwnershipRoster | null): Promise<RereadResult> {
      const mine = ++latest;
      const fresh = await load(propertyId);
      if (mine !== latest) return { kind: 'stale' };
      if (!fresh) return { kind: 'failed' };
      return current && !rosterChanged(current, fresh) ? { kind: 'same', roster: fresh } : { kind: 'changed', roster: fresh };
    },
  };
}

export interface RereadEffect {
  /** undefined 代表留著畫面上的名單。 */
  roster: PropertyOwnershipRoster | undefined;
  covered: number[];
  failed: boolean;
  notice: string | null;
  /** 連續失敗的重試次數；成功時歸零。 */
  attempts: number;
}

/** 讀完之後畫面的變化。stale 回 null：不改任何東西。 */
export function rosterRereadEffect(result: RereadResult, covered: readonly number[], attempts: number): RereadEffect | null {
  switch (result.kind) {
    case 'stale':
      return null;
    case 'failed':
      return { roster: undefined, covered: [...covered], failed: true, notice: null, attempts: attempts + 1 };
    case 'same':
      return { roster: result.roster, covered: [...covered], failed: false, notice: null, attempts: 0 };
    case 'changed':
      return { roster: result.roster, covered: [], failed: false, notice: ROSTER_CHANGED_NOTICE, attempts: 0 };
  }
}
