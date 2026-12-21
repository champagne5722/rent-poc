import Link from 'next/link';
import { Button } from '@/components/reui/ui/button';
import { NativeSelect } from '@/components/reui/ui/native-select';
import { Label } from '@/components/reui/ui/label';
import type { BusinessOption } from '@/lib/case-create/businesses';
import type { AssetChoice } from '@/lib/case-create/submit';
import type { CreationBlockedNext } from '@/lib/property-case-entry';
import type { NewCaseKind } from '@/lib/property-case-entry';

// 建立租賃案件的欄位（#946，ADR-0113 決議 4、ADR-0094 第 1 步「選資產、選業務」）。只排版，不打 API，所以能在伺服端渲染測試。
// 資產已知（從資產列表或詳情進來）時只顯示名稱；從案件列表進來時讓使用者選。業務有租賃、委託管理、委託租賃、包租與轉租（#947、#948）。
// 包租從已接受的住宅包租申請建立，涵蓋申請在這件資產的每個租賃單位（ADR-0116）；轉租的租期由包租案件帶入。
// 委託管理與委託租賃從已接受的申請建立：委託人、受託人與標的由申請帶入，使用者不能改，所以欄位只有來源申請的選擇，沒有可填的當事人欄位。
// 擋下的原因與去處用 role=alert：建立前已知的（資產未核對）與送出後伺服端回的，同一個版面。

const LEASE_ONLY: readonly BusinessOption[] = [{ kind: 'lease', label: '租賃案件', blocked: null }];

/** 由申請帶入、使用者不能改的說明（委託管理與委託租賃）。 */
export const FROM_REQUEST_NOTE = '委託人、受託人與標的由申請帶入，在草稿不能修改。';

export interface RequestSourceView {
  /** 選單的值。包租與委託管理是申請編號；委託租賃一個租賃單位一個來源，是申請編號加租賃單位編號。 */
  key: string;
  /** 選單上的字，例如「2026-12-01 接受」。 */
  label: string;
  /** 申請在這件資產涵蓋的租賃單位數。 */
  unitCount: number;
  /** 委託租賃：這件案件針對的租賃單位名稱。 */
  unitName?: string;
}

export interface BlockedNotice {
  message: string;
  next?: CreationBlockedNext;
  /** 讀取失敗時的重試。 */
  retry?: () => void;
  /** 正在讀取：不是錯誤，不用錯誤的外框。 */
  pending?: boolean;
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
  /** 業務選項；沒給時只有租賃。 */
  options?: readonly BusinessOption[];
  kind?: NewCaseKind;
  onKind?: (kind: NewCaseKind) => void;
  /** 包租、委託管理與委託租賃的來源申請（已接受、涵蓋這件資產）。 */
  sources?: readonly RequestSourceView[];
  sourceKey?: string;
  onSource?: (key: string) => void;
}

export default function CreateCaseForm({ fixedAsset, choices, selectedId, onSelect, notice, disabled = false, options = LEASE_ONLY, kind = 'lease', onKind, sources = [], sourceKey, onSource }: CreateCaseFormProps) {
  const source = sources.find((x) => x.key === sourceKey) ?? sources[0];
  const fromRequest = kind === 'master_lease' || kind === 'management' || kind === 'letting_mandate';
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
        <NativeSelect id="create-case-business" className="w-full" value={kind} disabled={disabled || options.length < 2} onChange={(e) => onKind?.(e.target.value as NewCaseKind)}>
          {options.map((o) => (
            <option key={o.kind} value={o.kind}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      {fromRequest && sources.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="create-case-request">來源申請</Label>
          <NativeSelect id="create-case-request" className="w-full" value={source?.key ?? ''} disabled={disabled} onChange={(e) => onSource?.(e.target.value)}>
            {sources.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      {kind === 'master_lease' && source && <p className="text-sm text-muted-foreground">{`包租案件涵蓋申請在這件資產的 ${source.unitCount} 個租賃單位。`}</p>}
      {kind === 'management' && source && <p className="text-sm text-muted-foreground">{`委託管理案件涵蓋申請在這件資產的 ${source.unitCount} 個租賃單位。${FROM_REQUEST_NOTE}`}</p>}
      {kind === 'letting_mandate' && source && <p className="text-sm text-muted-foreground">{`委託租賃案件針對租賃單位「${source.unitName ?? '這個單位'}」。${FROM_REQUEST_NOTE}`}</p>}
      {kind === 'sublease' && <p className="text-sm text-muted-foreground">包租案件的租期會帶入轉租合約，在草稿不能修改。</p>}
      {notice && (
        <div role={notice.pending ? 'status' : 'alert'} className={`flex flex-col gap-1 rounded-md border px-3 py-2 text-sm ${notice.pending ? 'border-border text-muted-foreground' : 'border-destructive/40'}`}>
          <p className="break-words">{notice.message}</p>
          {notice.retry && (
            <Button type="button" size="sm" variant="outline" className="self-start" onClick={notice.retry}>
              重新讀取
            </Button>
          )}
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
