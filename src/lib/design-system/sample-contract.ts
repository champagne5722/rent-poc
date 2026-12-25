import { contractPdfRenderer } from '../contract-pdf';
import { currentTemplate } from '../template-registry';
import { bindTemplate } from '../clause-library';
import { DEFAULT_ROUTING } from '../signature-routing';
import type { LeaseContractFields } from '../types';

// 展示站簽名框編輯器用的示範合約（#1536）：用正式的產生函式印假資料，版面和真的合約相同。不讀資料庫，不含真實個資。
// 引用 PDF 產出函式（fs、pdf-lib），只有伺服器能引用。

const SAMPLE_FIELDS: LeaseContractFields = {
  ...bindTemplate([], { template: currentTemplate('lease') ?? undefined }),
  propertyName: '示範物件（假資料）',
  propertyAddress: '示範市示範區示範路 1 號',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  landlordName: '示範出租人',
  landlordEmail: 'landlord@example.com',
  tenantName: '示範承租人',
  tenantEmail: 'tenant@example.com',
  rent: 25000,
  deposit: 50000,
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  payDay: 5,
  extra: '這份合約是展示站的示範，內容都是假資料，不生效力。',
  routing: DEFAULT_ROUTING,
};

/** 資料很長的版本：名稱與地址很長，附屬設備 40 項，附件因此多出好幾頁。 */
const LONG_FIELDS: LeaseContractFields = {
  ...SAMPLE_FIELDS,
  propertyName: '示範物件（假資料），名稱很長，含地下二層平面車位編號 137 與屋頂儲藏室',
  propertyAddress: '示範市示範區示範路一段 188 巷 25 弄 7 號 12 樓之 3（管理委員會登記的門牌另有一個）',
  equipmentAnnex: Array.from({ length: 40 }, (_, i) => ({ movableId: String(i + 1).padStart(26, '0'), provider: 'owner', name: `示範設備 ${i + 1}`, quantity: 1, repair: 'landlord', note: '假資料' })),
};

export async function sampleContractPdf({ long = false }: { long?: boolean } = {}): Promise<Uint8Array> {
  return contractPdfRenderer('lease')!.render(long ? LONG_FIELDS : SAMPLE_FIELDS, {}, { signingMethod: 'online' });
}
