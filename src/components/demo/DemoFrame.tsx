import type { ReactNode } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';

// 示範站三頁（看驗證碼、信件、簡訊）共用的外框（#1520，ADR-0121 決議 3）：官方元件的簡單版，內容與換之前相同。
// 標題在左、動作在右；說明這一頁是什麼的提示放在標題下面。登入前就看得到，不套後台外框。

export default function DemoFrame({ title, action, notice, children }: { title: string; action?: ReactNode; notice: { title: string; description: string }; children: ReactNode }) {
  return (
    <ReuiRoot data-ds="linear" data-theme="reui" data-official="" className="min-h-svh bg-background">
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-medium">{title}</h1>
          {action}
        </div>
        <Alert role="note">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription>{notice.description}</AlertDescription>
        </Alert>
        {children}
      </main>
    </ReuiRoot>
  );
}
