'use client';

// 刊登的「照片」區（#866，ADR-0114，新版 #965）：新增、設為封面、移除。第一張是封面。
// 一次能選好幾張，逐張上傳；某一張失敗不影響其他張，失敗的逐張寫出原因。
// 請求、網址與文字在 src/lib/listings/photo-request.ts。

import { useRef, useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { checkPhotoFile, PHOTO_ACCEPTED_TYPES } from '@/components/inspection/photo-check';
import type { ApiCallResult } from '@/lib/api-call';
import { LISTING_PHOTO_TEXT as TEXT, listingPhotoUrl, MAX_PHOTOS_PER_LISTING, removeListingPhotoRequest, setListingCoverRequest, uploadListingPhoto } from '@/lib/listings/photo-request';

interface ListingPhotosProps {
  listingId: string;
  photoIds: readonly string[];
  /** 能不能新增與設封面 */
  canManage: boolean;
  /** 能不能移除。不能刊登時仍然要能收回照片 */
  canRemove: boolean;
}

export default function ListingPhotos({ listingId, photoIds, canManage, canRemove }: ListingPhotosProps) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const room = MAX_PHOTOS_PER_LISTING - photoIds.length;

  const upload = async (files: readonly File[]) => {
    const failed = files.slice(room).map((f) => `${f.name}：超過 ${MAX_PHOTOS_PER_LISTING} 張，沒有上傳`);
    const accepted = files.slice(0, room);
    setProblems([]);
    setNotice('');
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
      setNotice(`已新增 ${uploaded} 張照片`);
      router.refresh();
    }
  };

  const change = async (photoId: string, action: () => Promise<ApiCallResult<unknown>>, success: string) => {
    setBusyId(photoId);
    setNotice('');
    setProblems([]);
    try {
      const result = await action();
      if (result.ok) {
        setNotice(success);
        router.refresh();
      } else {
        setProblems([result.message]);
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label={TEXT.title} className="flex flex-col gap-2">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 text-sm">
        <h3 className="font-medium">
          {TEXT.title}（{photoIds.length} / {MAX_PHOTOS_PER_LISTING}）
        </h3>
        {canManage && room > 0 && (
          <>
            <input
              ref={input}
              type="file"
              multiple
              accept={PHOTO_ACCEPTED_TYPES.join(',')}
              aria-label={TEXT.add}
              tabIndex={-1}
              className="sr-only"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length > 0) void upload(files);
              }}
            />
            <Button type="button" size="sm" variant="outline" disabled={progress !== null} aria-busy={progress !== null} onClick={() => input.current?.click()}>
              {progress ? `${TEXT.uploading} ${progress.done + 1} / ${progress.total}` : TEXT.add}
            </Button>
          </>
        )}
      </div>
      {canManage && <p className="text-xs text-muted-foreground">{room > 0 ? `${TEXT.rule}${TEXT.privacy}` : TEXT.full}</p>}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">
        {notice}
      </p>
      {problems.length > 0 && (
        <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
          <p className="font-medium">{problems.length} 張沒有成功</p>
          <ul className="mt-1 list-disc pl-5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      {photoIds.length === 0 ? (
        <p className="text-sm">{TEXT.missing}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {photoIds.map((id, i) => {
            const label = `第 ${i + 1} 張照片`;
            return (
              <li key={id} className="flex flex-col gap-1.5">
                <Image className="aspect-[4/3] w-full rounded-md border object-cover" src={listingPhotoUrl(listingId, id)} alt={i === 0 ? `${label}，${TEXT.cover}` : label} width={240} height={180} unoptimized />
                <div className="flex flex-wrap items-center gap-1.5">
                  {i === 0 && <Badge variant="outline">{TEXT.cover}</Badge>}
                  {canManage && i > 0 && (
                    <Button type="button" size="xs" variant="outline" disabled={busyId === id} aria-label={`${TEXT.setCover}：${label}`} onClick={() => void change(id, () => setListingCoverRequest(listingId, id), TEXT.coverSet)}>
                      {TEXT.setCover}
                    </Button>
                  )}
                  {canRemove && (
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button type="button" size="xs" variant="outline" disabled={busyId === id} aria-label={`${TEXT.remove}：${label}`}>
                          {TEXT.remove}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{TEXT.removeConfirm.title}</AlertDialogTitle>
                          <AlertDialogDescription>{TEXT.removeConfirm.description}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{TEXT.removeConfirm.cancel}</AlertDialogCancel>
                          <AlertDialogAction variant="destructive" onClick={() => void change(id, () => removeListingPhotoRequest(listingId, id), TEXT.removed)}>
                            {TEXT.removeConfirm.ok}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
