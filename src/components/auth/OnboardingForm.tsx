'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CircleAlertIcon, CircleCheckIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/reui/official/ui/field';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/official/ui/toggle-group';
import { statutoryTitle, type LicenseKind } from '@/lib/labels';
import AuthField from './AuthField';
import BusyIcon from './BusyIcon';
import { postJson } from './auth-logic';
import LogoutAction from './LogoutAction';
import { firstInvalid, practiceFormErrors, toggleKind, type OnboardingFormValues, type OnboardingErrors } from './onboarding-form-logic';

// 第一次登入、帳號還沒有任何身分時的畫面（MIL-106，ADR-0022 決議 4；#1520 換成官方元件）：
// 選「我是屋主」建屋主組織，或選「我是經理人」填統編、組織型態與業別，建執業主體組織與待驗證的業別。
// 放在登入頁的卡片內（/login?notice=no-identity）。經理人的送出結果一律顯示「已送出」，
// 不論統編是第一次登錄還是已被別的組織登錄，畫面不透露差別。

type Step = 'choose' | 'owner' | 'practice' | 'submitted';

const KIND_OPTIONS: Array<{ value: LicenseKind; companyOnly: boolean }> = [
  { value: 'management', companyOnly: true },
  { value: 'master_lease', companyOnly: true },
  { value: 'brokerage', companyOnly: false },
];

const FIELD_NAMES = new Set(['name', 'taxId', 'entityType', 'kinds']);
const FIELD_ID = { name: 'onboarding-name', taxId: 'onboarding-taxId', entityType: 'onboarding-entityType', kinds: 'onboarding-kinds' } as const;
const EMPTY_VALUES: OnboardingFormValues = { name: '', taxId: '', entityType: 'company', kinds: [] };
const CHOOSE_OWNER_ID = 'onboarding-choose-owner';
const ENTER_ID = 'onboarding-enter';

export default function OnboardingForm() {
  const [step, setStep] = useState<Step>('choose');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [redirectTo, setRedirectTo] = useState('/');
  const [values, setValues] = useState<OnboardingFormValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<OnboardingErrors>({});
  // 送出中（含請求還沒回來）不能重複送出：state 還沒更新時的連按也擋下
  const sending = useRef(false);

  // 換步後把焦點移到新步驟的第一個可操作項目（frontend-guidance F16）。
  // 進到填寫步驟時由名稱欄位的 autoFocus 處理；這裡處理按「返回」回到選身分，以及送出後的結果畫面。
  const cameFrom = useRef<Step>('choose');
  useEffect(() => {
    const previous = cameFrom.current;
    cameFrom.current = step;
    if (previous === step) return;
    if (step === 'choose') document.getElementById(CHOOSE_OWNER_ID)?.focus();
    if (step === 'submitted') document.getElementById(ENTER_ID)?.focus();
  }, [step]);

  function back() {
    setStep('choose');
    setError(null);
    setErrors({});
    setValues(EMPTY_VALUES);
  }

  const isOwner = step === 'owner';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current) return;
    const found = practiceFormErrors(values, isOwner ? 'owner' : 'practice');
    setErrors(found);
    const first = firstInvalid(found);
    if (first) {
      document.getElementById(FIELD_ID[first])?.focus();
      return;
    }
    sending.current = true;
    setLoading(true);
    setError(null);
    try {
      const body = isOwner ? { name: values.name } : { name: values.name, taxId: values.taxId, entityType: values.entityType, kinds: values.kinds };
      const result = await postJson(isOwner ? '/api/onboarding/owner' : '/api/onboarding/practice', body);
      if (result.ok) {
        const to = result.body.data?.redirectTo ?? '/';
        if (isOwner) {
          window.location.assign(to);
          return;
        }
        setRedirectTo(to);
        setStep('submitted');
      } else {
        const message = result.body.error ?? '建立失敗，請稍後再試';
        if (result.body.field && FIELD_NAMES.has(result.body.field)) {
          setErrors({ [result.body.field]: message });
          document.getElementById(FIELD_ID[result.body.field as keyof typeof FIELD_ID])?.focus();
        } else {
          setError(message);
        }
      }
    } catch {
      setError('網路發生問題，請稍後再試');
    }
    sending.current = false;
    setLoading(false);
  }

  if (step === 'submitted') {
    return (
      <div className="flex flex-col gap-4">
        <Alert role="status">
          <CircleCheckIcon aria-hidden />
          <AlertTitle>已送出登錄</AlertTitle>
          <AlertDescription>平台營運者核對業別後才會開通。</AlertDescription>
        </Alert>
        <Button id={ENTER_ID} type="button" className="w-full" onClick={() => window.location.assign(redirectTo)}>
          進入案件列表
        </Button>
      </div>
    );
  }

  if (step === 'choose') {
    return (
      <div className="flex flex-col gap-4">
        <p>這個帳號還沒有加入任何組織。請選擇你的身分，我們會建立第一個組織。</p>
        {/* P0-21 AC6：email 不屬於任何案件時，只說「沒有案件」，不提示案件是否存在 */}
        <p className="text-muted-foreground">沒有案件。承租人請確認使用簽約時填寫的 email 登入。</p>
        <div className="flex flex-col gap-2">
          <Button id={CHOOSE_OWNER_ID} type="button" variant="outline" size="lg" className="h-auto w-full flex-col items-start gap-0 py-2" onClick={() => setStep('owner')}>
            <span className="font-medium">我是屋主</span>
            <span className="font-normal text-muted-foreground">管理自己的物件與出租合約</span>
          </Button>
          <Button type="button" variant="outline" size="lg" className="h-auto w-full flex-col items-start gap-0 py-2" onClick={() => setStep('practice')}>
            <span className="font-medium">我是經理人</span>
            <span className="font-normal text-muted-foreground">以代管、包租或經紀業者的名義執業</span>
          </Button>
        </div>
        <p className="text-muted-foreground">受邀加入別人的組織？請先請管理員用這個 email 邀請你，再登入一次。</p>
        <LogoutAction label="登出並改用其他 email" />
      </div>
    );
  }

  const firmSelected = values.entityType === 'firm';
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <h2 className="font-medium">{isOwner ? '建立屋主組織' : '登錄執業主體'}</h2>
      {error && (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      <FieldGroup>
        <AuthField
          id={FIELD_ID.name}
          label={isOwner ? '組織名稱' : '公司或商號名稱'}
          autoComplete="organization"
          // 第一次登入只有一件事要做，進畫面自動聚焦是使用者預期的行為
          autoFocus
          placeholder={isOwner ? '例如：王小明的屋主組織' : '例如：安心代管有限公司'}
          value={values.name}
          error={errors.name}
          onChange={(event) => setValues({ ...values, name: event.target.value })}
        />

        {!isOwner && (
          <>
            <AuthField
              id={FIELD_ID.taxId}
              label="統一編號"
              inputMode="numeric"
              maxLength={8}
              placeholder="8 碼數字"
              value={values.taxId}
              error={errors.taxId}
              onChange={(event) => setValues({ ...values, taxId: event.target.value })}
            />
            <FieldSet>
              <FieldLegend variant="label">組織型態</FieldLegend>
              <ToggleGroup
                id={FIELD_ID.entityType}
                aria-describedby={errors.entityType ? 'onboarding-entityType-error' : undefined}
                aria-invalid={errors.entityType ? true : undefined}
                type="single"
                variant="outline"
                aria-label="組織型態"
                value={values.entityType}
                onValueChange={(next) => {
                  // 單選：再按一次已選的選項不取消
                  if (next !== 'company' && next !== 'firm') return;
                  // 商號不能登錄代管與包租，切換時順手取消
                  setValues({ ...values, entityType: next, kinds: next === 'firm' ? values.kinds.filter((k) => k === 'brokerage') : values.kinds });
                }}
              >
                <ToggleGroupItem value="company">公司</ToggleGroupItem>
                <ToggleGroupItem value="firm">商號</ToggleGroupItem>
              </ToggleGroup>
              {errors.entityType && <FieldError id="onboarding-entityType-error">{errors.entityType}</FieldError>}
            </FieldSet>
            <FieldSet
              id={FIELD_ID.kinds}
              tabIndex={-1}
              data-invalid={errors.kinds ? true : undefined}
              aria-describedby={[errors.kinds ? 'onboarding-kinds-error' : null, firmSelected ? 'onboarding-kinds-description' : null].filter(Boolean).join(' ') || undefined}
            >
              <FieldLegend variant="label">業別</FieldLegend>
              {firmSelected && <FieldDescription id="onboarding-kinds-description">租賃住宅代管與包租限公司登錄，商號只能登錄不動產經紀業。</FieldDescription>}
              <FieldGroup className="gap-3">
                {KIND_OPTIONS.map((option) => {
                  const id = `onboarding-kind-${option.value}`;
                  const disabled = option.companyOnly && firmSelected;
                  return (
                    <Field key={option.value} orientation="horizontal" data-disabled={disabled || undefined}>
                      <Checkbox
                        id={id}
                        name="kinds"
                        value={option.value}
                        checked={values.kinds.includes(option.value)}
                        disabled={disabled}
                        aria-invalid={errors.kinds ? true : undefined}
                        onCheckedChange={(checked) => setValues({ ...values, kinds: toggleKind(values.kinds, option.value, checked === true) })}
                      />
                      <FieldLabel htmlFor={id} className="font-normal">
                        {statutoryTitle(option.value)}
                      </FieldLabel>
                    </Field>
                  );
                })}
              </FieldGroup>
              {errors.kinds && <FieldError id="onboarding-kinds-error">{errors.kinds}</FieldError>}
            </FieldSet>
          </>
        )}
      </FieldGroup>

      <div className="flex gap-2">
        <Button type="submit" disabled={loading} aria-busy={loading || undefined}>
          {loading && <BusyIcon />}
          {isOwner ? '建立屋主組織' : '送出登錄'}
        </Button>
        <Button type="button" variant="outline" onClick={back} disabled={loading}>
          返回
        </Button>
      </div>
    </form>
  );
}
