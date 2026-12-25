'use client';

import { Typography } from 'antd';
import Image from 'next/image';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairPhoto } from '@/lib/repairs/types';
import { repairPhotoUrl } from '@/lib/repairs/repair-api';
import styles from './repairs.module.css';

// 修繕照片的縮圖列表（MIL-133 畫面段）。照片經 API 下載，網址帶案件與修繕紀錄。
// 替代文字用照片說明，沒有說明時用「修繕照片」加序號。紀錄寫入後照片不能刪除，所以沒有刪除鈕。

const THUMB_WIDTH = 288;
const THUMB_HEIGHT = 216;

/** 照片的替代文字。序號從 1 起算，是這份列表內的順序。 */
export function photoAlt(photo: Pick<RepairPhoto, 'caption'>, index: number): string {
  const caption = photo.caption.trim();
  return caption !== '' ? caption : REPAIR_TEXT.imageOf(index + 1);
}

export interface RepairPhotoGridProps {
  caseId: string;
  repairId: string;
  photos: readonly Pick<RepairPhoto, 'id' | 'caption'>[];
  /** 照片的下載網址。預設是業者端的 /api/cases/...。承租人端傳 /api/tenant/cases/... 的網址。 */
  photoUrlOf?: (photoId: string) => string;
}

export default function RepairPhotoGrid({ caseId, repairId, photos, photoUrlOf }: RepairPhotoGridProps) {
  if (photos.length === 0) return <Typography.Text type="secondary">{REPAIR_TEXT.photosEmpty}</Typography.Text>;
  return (
    <ul className={styles.photoGrid} aria-label={REPAIR_TEXT.photosTitle}>
      {photos.map((photo, index) => (
        <li key={photo.id} className={styles.photoItem}>
          <Image className={styles.photoImage} src={photoUrlOf ? photoUrlOf(photo.id) : repairPhotoUrl(caseId, repairId, photo.id)} alt={photoAlt(photo, index)} width={THUMB_WIDTH} height={THUMB_HEIGHT} unoptimized />
          {photo.caption.trim() !== '' && <Typography.Text className={`${styles.photoCaption} type-caption`}>{photo.caption}</Typography.Text>}
        </li>
      ))}
    </ul>
  );
}
