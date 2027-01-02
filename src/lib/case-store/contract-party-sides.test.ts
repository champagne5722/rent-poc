import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTRACT_TYPES, partyOf } from '../contract-types';
import { practiceRoleOf } from '../contract-types/signatory';
import { createTestDb, type TestDb } from '../pg/test-harness';
import type { ContractFields } from '../types';

// 「自己簽過的合約」依契約類型實際的兩方判斷（#1783）。資料庫的對照表 org.contract_party_sides（migration 0611）
// 必須和程式的契約類型定義（partyOf、practiceRoleOf）一致：新增契約類型或改欄位時，這個測試會指出資料庫沒有跟上。

const SIDES = ['landlord', 'tenant', 'mandator', 'mandatary'] as const;
const RELATION_OF: Record<(typeof SIDES)[number], string> = { landlord: 'lessor', tenant: 'lessee', mandator: 'mandator', mandatary: 'mandatary' };
/** 每一組欄位放不同的值，從 partyOf 取回的值看出這一方用的是哪一組。 */
const PROBE = Object.fromEntries(SIDES.flatMap((side) => [[`${side}Name`, `${side}-name`], [`${side}Email`, `${side}-email`]])) as unknown as ContractFields;

describe('資料庫的契約兩方對照表和程式的契約類型定義一致', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  beforeAll(async () => {
    testDb = await createTestDb();
    db = await testDb.raw();
  });
  afterAll(async () => {
    await db.close();
    await testDb.close();
  });

  for (const type of CONTRACT_TYPES) {
    it(`${type}：兩方各用哪一組欄位、哪一方是業者`, async () => {
      const expected = (['party_a', 'party_b'] as const)
        .map((role) => {
          const party = partyOf({ contract_type: type, fields: PROBE }, role);
          const side = SIDES.find((s) => party.name === `${s}-name` && party.email === `${s}-email`);
          if (!side) throw new Error(`${type} 的 ${role} 用的欄位不在對照範圍，資料庫的對照表要一起改`);
          return { relation: RELATION_OF[side], side, is_practice: practiceRoleOf(type) === role };
        })
        .sort((a, b) => a.relation.localeCompare(b.relation));
      const { rows } = await db.query(`SELECT relation, side, is_practice FROM org.contract_party_sides($1) ORDER BY relation`, [type]);
      expect(rows).toEqual(expected);
    });
  }

  it('不認得的契約類型沒有任何一方', async () => {
    expect((await db.query(`SELECT 1 FROM org.contract_party_sides('unknown')`)).rows).toEqual([]);
  });
});
