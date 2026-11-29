'use client';

import { Button, Popconfirm, Typography } from 'antd';
import Image from 'next/image';
import type { InspectionPhoto, InspectionRow } from '@/lib/inspection-records/types';
import { INSPECTION_TEXT } from '@/lib/labels/inspection-labels';
import { photoUrl } from './inspection-api';
import styles from './inspection.module.css';

// 點交照片的縮圖列表（MIL-135 畫面段）。照片經 API 下載，網址帶案件與點交紀錄。
// 替代文字用照片說明，沒有說明時用「點交照片」加序號。草稿時每張有刪除鈕，其他狀態唯讀。

const THUMB_WIDTH = 288;
const THUMB_HEIGHT = 216;

/** 照片的替代文字。序號從 1 起算，是這份列表內的順序。 */
export function photoAlt(photo: Pick<InspectionPhoto, 'caption'>, index: number): string {
  const caption = photo.caption.trim();
  return caption !== '' ? caption : `${INSPECTION_TEXT.photosTitle} ${index + 1}`;
}

/** 縮圖列表用到的欄位。承租人端的照片（沒有別人的識別碼）也符合。 */
export type GridPhoto = Pick<InspectionPhoto, 'id' | 'caption' | 'rowNo'>;

export interface InspectionPhotoGridProps<P extends GridPhoto = InspectionPhoto> {
  caseId: string;
  inspectionId: string;
  photos: readonly P[];
  rows?: readonly Pick<InspectionRow, 'rowNo' | 'name'>[];
  /** 有值時每張照片有刪除鈕。回傳的 Promise 完成前按鈕顯示載入中。 */
  onRemove?: (photo: P) => Promise<void>;
  emptyText?: string;
  /** 照片的網址。不傳時用業者端的 /api/cases 路徑，承租人端傳 /api/tenant/cases 的路徑。 */
  photoSrc?: (photoId: string) => string;
}

export default function InspectionPhotoGrid<P extends GridPhoto = InspectionPhoto>({ caseId, inspectionId, photos, rows = [], onRemove, emptyText = INSPECTION_TEXT.photosEmpty, photoSrc }: InspectionPhotoGridProps<P>) {
  if (photos.length === 0) return <Typography.Text type="secondary">{emptyText}</Typography.Text>;
  const rowName = (rowNo: number | null) => (rowNo === null ? null : rows.find((r) => r.rowNo === rowNo)?.name ?? `第 ${rowNo + 1} 列設備`);
  return (
    <ul className={styles.photoGrid} aria-label={INSPECTION_TEXT.photosTitle}>
      {photos.map((photo, index) => {
        const alt = photoAlt(photo, index);
        const linkedRow = rowName(photo.rowNo);
        return (
          <li key={photo.id} className={styles.photoItem}>
            <Image
              className={styles.photoImage}
              src={photoSrc ? photoSrc(photo.id) : photoUrl(caseId, inspectionId, photo.id)}
              alt={alt}
              width={THUMB_WIDTH}
              height={THUMB_HEIGHT}
              unoptimized
            />
            {linkedRow && <Typography.Text className={`${styles.photoCaption} type-caption`}>設備：{linkedRow}</Typography.Text>}
            {photo.caption.trim() !== '' && <Typography.Text className={`${styles.photoCaption} type-caption`}>{photo.caption}</Typography.Text>}
            {onRemove && <RemoveButton alt={alt} onConfirm={() => onRemove(photo)} />}
          </li>
        );
      })}
    </ul>
  );
}

function RemoveButton({ alt, onConfirm }: { alt: string; onConfirm: () => Promise<void> }) {
  return (
    <Popconfirm title={INSPECTION_TEXT.photoRemoveConfirm} okText={INSPECTION_TEXT.photoRemove} cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void onConfirm()}>
      <Button size="small" danger aria-label={`${INSPECTION_TEXT.photoRemove}：${alt}`}>
        {INSPECTION_TEXT.photoRemove}
      </Button>
    </Popconfirm>
  );
}
