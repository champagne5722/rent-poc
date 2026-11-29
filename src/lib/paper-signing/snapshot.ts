import { partyOf } from '../contract-types';
import { documentNameOf, signerRoleTitle, type ContractType } from '../labels';
import type { ContractFields } from '../types';

// 確認頁顯示的資料快照（MIL-248）。發出確認連結時由業者端的伺服器程式組好，存進 org.paper_confirmations.snapshot。
// 鍵集合固定（資料庫 org.paper_snapshot_wellformed 檢查），公開函式只讀這八個鍵。
// 內容只有確認需要的最少資料：業者名稱、文件名、雙方的法定稱謂與姓名、租賃標的地址、這個席位的稱謂。
// 不放 email、電話、證件字號、合約與物件的編號，也不放物件是否在平台以外的任何資料。

export interface ConfirmationSnapshot {
  document_name: string;
  practice_name: string;
  party_a_title: string;
  party_a_name: string;
  party_b_title: string;
  party_b_name: string;
  /** 租賃標的地址。委託管理合約沒有單一標的，是空字串（標的清單在契約內）。 */
  property_address: string;
  /** 這個確認連結的席位的法定稱謂，例如「承租人」。 */
  seat_title: string;
}

const MAX_LENGTH = 300;

export interface SnapshotInput {
  contractType: ContractType;
  fields: ContractFields;
  /** 業者名稱，也就是主辦組織的名稱。 */
  practiceName: string;
  /** 這個連結對應的席位。 */
  seatRole: 'party_a' | 'party_b';
}

/** 單一標的的租賃類合約有地址。委託管理合約沒有。 */
function propertyAddressOf(fields: ContractFields): string {
  const address = (fields as { propertyAddress?: unknown }).propertyAddress;
  return typeof address === 'string' ? address : '';
}

const clip = (value: string) => value.trim().slice(0, MAX_LENGTH);

export function buildConfirmationSnapshot(input: SnapshotInput): ConfirmationSnapshot {
  const typed = { contract_type: input.contractType, fields: input.fields };
  return {
    document_name: clip(documentNameOf(input.contractType)),
    practice_name: clip(input.practiceName),
    party_a_title: signerRoleTitle('party_a', input.contractType),
    party_a_name: clip(partyOf(typed, 'party_a').name),
    party_b_title: signerRoleTitle('party_b', input.contractType),
    party_b_name: clip(partyOf(typed, 'party_b').name),
    property_address: clip(propertyAddressOf(input.fields)),
    seat_title: signerRoleTitle(input.seatRole, input.contractType),
  };
}
