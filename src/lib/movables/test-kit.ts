// 測試用：在一個物件的租賃單位裡登記一件動產。只給測試用。
import { listVocabulary } from '@/lib/properties';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { Movable } from '@/lib/types';
import { registerMovable, type RegisterMovableInput } from './index';

export async function placeMovable(tx: OrgTx, propertyId: string, kindName: string, extra: Omit<RegisterMovableInput, 'kindId' | 'rentalUnitId'> = {}): Promise<Movable> {
  const kind = (await listVocabulary(tx)).find((v) => v.name === kindName);
  if (!kind) throw new Error(`沒有「${kindName}」這個種類`);
  const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
  if (!rows[0]) throw new Error('找不到物件');
  const result = await registerMovable(tx, { kindId: kind.id, rentalUnitId: rows[0].rental_unit_id, ...extra });
  if (!result.ok) throw new Error(`登記動產失敗：${result.reason}`);
  return result.movable;
}
