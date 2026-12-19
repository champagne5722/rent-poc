import Link from 'next/link';
import { NativeSelect } from '@/components/reui/ui/native-select';
import { Label } from '@/components/reui/ui/label';
import type { AssetChoice } from '@/lib/case-create/submit';
import type { CreationBlockedNext } from '@/lib/property-case-entry';

// 建立租賃案件的欄位（#946，ADR-0113 決議 4、ADR-0094 第 1 步「選資產、選業務」）。只排版，不打 API，所以能在伺服端渲染測試。
// 資產已知（從資產列表或詳情進來）時只顯示名稱；從案件列表進來時讓使用者選。業務目前只有租賃，包租與轉租是 #947，委託管理與委託租賃是 #948。
// 擋下的原因與去處用 role=alert：建立前已知的（資產未核對）與送出後伺服端回的，同一個版面。

export const LEASE_BUSINESS_LABEL = '租賃案件';

export interface BlockedNotice {
  message: string;
  next?: CreationBlockedNext;
}

export interface CreateCaseFormProps {
  /** 資產已知。 */
  fixedAsset?: { id: string; title: string };
  /** 要選資產時的選項；null 是載入中。 */
  choices: readonly AssetChoice[] | null;
  selectedId: string;
  onSelect: (id: string) => void;
  /** 建立前已知或送出後回的原因。 */
  notice: BlockedNotice | null;
  disabled?: boolean;
}

export default function CreateCaseForm({ fixedAsset, choices, selectedId, onSelect, notice, disabled = false }: CreateCaseFormProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="create-case-asset">資產</Label>
        {fixedAsset ? (
          <p id="create-case-asset" className="text-sm font-medium break-words">
            {fixedAsset.title}
          </p>
        ) : choices === null ? (
          <p id="create-case-asset" className="text-sm text-muted-foreground">
            載入資產中
          </p>
        ) : choices.length === 0 ? (
          <p id="create-case-asset" className="text-sm text-muted-foreground">
            目前沒有可以建立案件的資產。
          </p>
        ) : (
          <NativeSelect id="create-case-asset" className="w-full" value={selectedId} disabled={disabled} onChange={(e) => onSelect(e.target.value)}>
            <option value="">選擇資產</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.blocked ? `${c.title}（尚未核對）` : c.title}
              </option>
            ))}
          </NativeSelect>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="create-case-business">業務</Label>
        <NativeSelect id="create-case-business" className="w-full" value="lease" disabled onChange={() => undefined}>
          <option value="lease">{LEASE_BUSINESS_LABEL}</option>
        </NativeSelect>
      </div>
      {notice && (
        <div role="alert" className="flex flex-col gap-1 rounded-md border border-destructive/40 px-3 py-2 text-sm">
          <p className="break-words">{notice.message}</p>
          {notice.next && (
            <Link href={notice.next.href} className="inline-flex min-h-9 items-center font-medium underline underline-offset-2">
              {notice.next.label}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
