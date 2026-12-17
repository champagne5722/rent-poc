'use client';

// 刊登卡片的「照片」區（#866，ADR-0113）：新增、設為封面、移除。第一張是封面。
// 一次能選好幾張，逐張上傳；某一張失敗不影響其他張，失敗的逐張寫出原因。
// 請求、網址與文字在 src/lib/listings/photo-request.ts，後台換版型時沿用。

import { useState } from 'react';
import { Alert, App as AntApp, Button, Flex, Popconfirm, Tag, Typography, Upload } from 'antd';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { checkPhotoFile, PHOTO_ACCEPTED_TYPES } from '@/components/inspection/photo-check';
import CardNote from '@/components/page/CardNote';
import type { ApiCallResult } from '@/lib/api-call';
import { LISTING_PHOTO_TEXT as TEXT, listingPhotoUrl, MAX_PHOTOS_PER_LISTING, removeListingPhotoRequest, setListingCoverRequest, uploadListingPhoto } from '@/lib/listings/photo-request';
import styles from './ListingPhotos.module.css';

interface ListingPhotosProps {
  listingId: string;
  photoIds: readonly string[];
  /** 能不能新增與設封面 */
  canManage: boolean;
  /** 能不能移除。不能刊登時仍然要能收回照片 */
  canRemove: boolean;
}

export default function ListingPhotos({ listingId, photoIds, canManage, canRemove }: ListingPhotosProps) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const room = MAX_PHOTOS_PER_LISTING - photoIds.length;

  const upload = async (files: readonly File[]) => {
    const failed = files.slice(room).map((f) => `${f.name}：超過 ${MAX_PHOTOS_PER_LISTING} 張，沒有上傳`);
    const accepted = files.slice(0, room);
    setProblems([]);
    let uploaded = 0;
    for (const [i, file] of accepted.entries()) {
      setProgress({ done: i, total: accepted.length });
      const problem = checkPhotoFile(file);
      const result: ApiCallResult<unknown> = problem ? { ok: false, message: problem } : await uploadListingPhoto(listingId, file);
      if (result.ok) uploaded += 1;
      else failed.push(`${file.name}：${result.message}`);
    }
    setProgress(null);
    setProblems(failed);
    if (uploaded > 0) {
      message.success(`已新增 ${uploaded} 張照片`);
      router.refresh();
    }
  };

  const change = async (photoId: string, action: () => Promise<ApiCallResult<unknown>>, success: string) => {
    setBusyId(photoId);
    try {
      const result = await action();
      if (result.ok) {
        message.success(success);
        router.refresh();
      } else {
        message.error({ content: result.message, duration: 6 });
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label={TEXT.title}>
      <Flex vertical gap="small">
        <Flex align="center" justify="space-between" gap="small">
          <Typography.Text strong>
            {TEXT.title}（{photoIds.length} / {MAX_PHOTOS_PER_LISTING}）
          </Typography.Text>
          {canManage && room > 0 && (
            <Upload
              accept={PHOTO_ACCEPTED_TYPES.join(',')}
              multiple
              showUploadList={false}
              disabled={progress !== null}
              beforeUpload={(file, files) => {
                // 選了幾張就會呼叫幾次，只在第一張時整批處理。回傳 false：不用元件內建的上傳
                if (file === files[0]) void upload(files);
                return false;
              }}
            >
              <Button loading={progress !== null}>{progress ? `${TEXT.uploading} ${progress.done + 1} / ${progress.total}` : TEXT.add}</Button>
            </Upload>
          )}
        </Flex>
        {canManage && <CardNote>{room > 0 ? `${TEXT.rule}${TEXT.privacy}` : TEXT.full}</CardNote>}
        {problems.length > 0 && (
          <Alert
            type="error"
            showIcon
            role="alert"
            title={`${problems.length} 張沒有上傳`}
            description={
              <ul className={styles.problems}>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            }
          />
        )}
        {photoIds.length === 0 ? (
          <Typography.Text>{TEXT.missing}</Typography.Text>
        ) : (
          <ul className={styles.grid}>
            {photoIds.map((id, i) => {
              const label = `第 ${i + 1} 張照片`;
              return (
                <li key={id} className={styles.item}>
                  <Image className={styles.image} src={listingPhotoUrl(listingId, id)} alt={i === 0 ? `${label}，${TEXT.cover}` : label} width={240} height={180} unoptimized />
                  <Flex align="center" gap="small" wrap>
                    {i === 0 && <Tag>{TEXT.cover}</Tag>}
                    {canManage && i > 0 && (
                      <Button size="small" loading={busyId === id} aria-label={`${TEXT.setCover}：${label}`} onClick={() => void change(id, () => setListingCoverRequest(listingId, id), TEXT.coverSet)}>
                        {TEXT.setCover}
                      </Button>
                    )}
                    {canRemove && (
                      <Popconfirm
                        title={TEXT.removeConfirm.title}
                        description={TEXT.removeConfirm.description}
                        okText={TEXT.removeConfirm.ok}
                        cancelText={TEXT.removeConfirm.cancel}
                        okButtonProps={{ danger: true }}
                        onConfirm={() => void change(id, () => removeListingPhotoRequest(listingId, id), TEXT.removed)}
                      >
                        <Button size="small" danger disabled={busyId === id} aria-label={`${TEXT.remove}：${label}`}>
                          {TEXT.remove}
                        </Button>
                      </Popconfirm>
                    )}
                  </Flex>
                </li>
              );
            })}
          </ul>
        )}
      </Flex>
    </section>
  );
}
