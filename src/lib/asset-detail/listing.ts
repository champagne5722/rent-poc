import type { ListingEligibility } from '../case-model';
import { LISTING_BLOCKED_MESSAGE } from '../listings/display';
import type { MarkedLocation } from '../listings/input';
import type { Listing } from '../listings/repository';

// 資產詳情的刊登區（#965）的資料形狀與判斷。資格由案件模型推導（deriveListingEligibility，ADR-0106 決議 6），
// 這裡只把「資格」和「角色有沒有管理權限」換成畫面要的幾個旗標與原因：能做的才給按鈕，不能做的寫原因。
// 真正的檢查仍在各 API（建立、修改、發布、下架、照片）；畫面的旗標與它們用同一套資格，不會多出會失敗的按鈕。

/** 標位置時，地圖從哪裡開始看。 */
export interface ListingPlace {
  /** 物件所在的縣市加鄉鎮市區，例如「臺北市大安區」 */
  area: string | null;
  /** 物件資料的座標，只當建議 */
  suggestion: MarkedLocation | null;
}

export interface AssetListingView {
  /** 刊登掛在哪一個租賃單位上：網址上的物件編號，建立刊登的 API 用它。 */
  propertyId: string;
  /** 這個單位最近的一筆刊登；沒有時是 null。 */
  listing: Listing | null;
  /** 能建立與修改（含設定位置與照片）。 */
  canEdit: boolean;
  /** 能發布。 */
  canPublish: boolean;
  /** 能移除照片。不能刊登時照片可能還公開著，所以仍然能移除（ADR-0114 決議 4）。 */
  canRemovePhotos: boolean;
  /** 不能建立、修改或發布的原因；都能時是 null。 */
  blockedReason: string | null;
  /** 發布時要指定的經紀人候選（經紀業者的委託租賃，ADR-0106 決議 10）；不必指定時是 null。 */
  brokers: { employmentId: string; name: string }[] | null;
  place: ListingPlace;
}

export const READ_ONLY_REASON = '你的角色不能建立或修改刊登，只能查看';

export interface AssetListingInput {
  propertyId: string;
  listing: Listing | null;
  eligibility: ListingEligibility;
  /** 角色有沒有 `property.manage`。 */
  canManage: boolean;
  brokers: { employmentId: string; name: string }[];
  place: ListingPlace;
}

export function assetListingView({ propertyId, listing, eligibility, canManage, brokers, place }: AssetListingInput): AssetListingView {
  if (eligibility.eligible) {
    return {
      propertyId,
      listing,
      canEdit: canManage,
      canPublish: canManage,
      canRemovePhotos: canManage,
      blockedReason: canManage ? null : READ_ONLY_REASON,
      brokers: eligibility.requiresDesignatedBroker ? brokers : null,
      place,
    };
  }
  // 單位已出租：草稿得先改好，發布時才擋（和建立、修改的 API 一致）
  const draftAllowed = eligibility.reason === 'unit_leased';
  return {
    propertyId,
    listing,
    canEdit: canManage && draftAllowed,
    canPublish: false,
    canRemovePhotos: canManage,
    blockedReason: LISTING_BLOCKED_MESSAGE[eligibility.reason],
    brokers: null,
    place,
  };
}
