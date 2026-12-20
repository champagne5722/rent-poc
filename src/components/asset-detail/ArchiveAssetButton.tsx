'use client';

// 資產詳情的「封存」動作（#1123 第 2 項，舊畫面的 ArchivePropertyButton 在 #903 移除）。
// 封存是重大操作：先開確認視窗（ui.md 規則 3）。封存不是永久刪除，已建立的案件與合約不會取消，所以按鈕不用 destructive 樣式。
// 成功後回到資產列表（預設列表看不到已封存的物件）。失敗留在原頁，顯示伺服端的訊息。

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { ARCHIVE_BUTTON_TEXT, ARCHIVE_CONFIRM, PROPERTIES_LIST_HREF, requestArchive } from '@/lib/properties/archive-display';

export default function ArchiveAssetButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const archive = async () => {
    setBusy(true);
    setError(null);
    const outcome = await requestArchive(id);
    setBusy(false);
    if (outcome.kind === 'failed') {
      setError(outcome.message);
      return;
    }
    router.push(PROPERTIES_LIST_HREF);
  };

  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button size="sm" variant="outline" disabled={busy} aria-busy={busy}>
            {ARCHIVE_BUTTON_TEXT}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{ARCHIVE_CONFIRM.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {title}。{ARCHIVE_CONFIRM.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{ARCHIVE_CONFIRM.cancel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void archive()}>{ARCHIVE_CONFIRM.ok}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
