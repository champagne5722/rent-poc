'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CircleAlertIcon, CircleCheckIcon } from 'lucide-react';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { AUTH_CONFIG } from '@/lib/auth/config';
import type { DemoLoginAccount } from '@/lib/demo-seed/login-accounts';
import { normalizeOtpInput } from '@/lib/otp-input';
import AuthField from './AuthField';
import AuthPanel from './AuthPanel';
import { codeError, createSingleFlight, emailError, postJson, sendCodeOutcome, verifyOutcome } from './auth-logic';
import BusyIcon from './BusyIcon';
import DemoAccountNotice from './DemoAccountNotice';
import OnboardingForm from './OnboardingForm';

// 登入頁（MIL-103，ADR-0022；#1520 換成官方元件）：兩步。第一步輸入 email 寄驗證碼，第二步輸入收到的驗證碼。
// 通過驗證但還沒有身分的帳號，在同一張卡片內選屋主或經理人建第一個組織（MIL-106）。
// 不論 email 有沒有帳號，第一步的回應與畫面都相同。驗證碼錯誤、過期、用過、錯太多次，畫面訊息也相同。

// 數字取自 src/lib/auth/config.ts（假設值）
const DEFAULT_CODE_LENGTH = AUTH_CONFIG.otpLength;
const RESEND_SECONDS = Math.round(AUTH_CONFIG.otpResendIntervalMs / 1000);

type Step = 'email' | 'code';

const EMAIL_ID = 'login-email';
const CODE_ID = 'login-code';

// 進行中：按鈕文字不變，前面加圖示；狀態由按鈕的 aria-busy 表達（frontend-guidance A9）
function Busy({ loading, children }: { loading: boolean; children: string }) {
  return loading ? (
    <>
      <BusyIcon />
      {children}
    </>
  ) : (
    children
  );
}

export default function LoginForm({ next, noIdentity, demoAccounts = null }: { next: string; noIdentity: boolean; demoAccounts?: readonly DemoLoginAccount[] | null }) {
  const [resent, setResent] = useState(false);
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [emailInvalid, setEmailInvalid] = useState<string | null>(null);
  const [code, setCode] = useState('');
  // 這次要輸入幾碼，由伺服器告訴（累計猜錯多次的 email 會收到比較長的碼）
  const [codeLength, setCodeLength] = useState(DEFAULT_CODE_LENGTH);
  const [codeInvalid, setCodeInvalid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  // 驗證請求同一時間只送一次：填滿自動送出與 Enter 可能在同一個 tick 內連發，state 還沒更新
  const verifyFlight = useRef(createSingleFlight()).current;
  // 驗證成功、頁面正在導向時不再送出：已用過的驗證碼不能再送一次
  const redirecting = useRef(false);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  async function sendCode(address: string, isResend = false) {
    setLoading(true);
    setError(null);
    setResent(false);
    try {
      const outcome = sendCodeOutcome(await postJson('/api/auth/otp', { email: address }));
      if (outcome.kind === 'sent') {
        setEmail(address);
        setCodeLength(outcome.codeLength);
        setStep('code');
        setSecondsLeft(RESEND_SECONDS);
        if (isResend) {
          setResent(true);
          setCode('');
          setCodeInvalid(null);
          codeInputRef.current?.focus();
        }
      } else {
        setError(outcome.message);
        if (outcome.retryAfterSec !== undefined) setSecondsLeft(outcome.retryAfterSec);
        // 一分鐘內已經寄過一組到這個 email（可能不是在這個畫面要的），那一組仍然有效，所以直接讓他輸入
        if (outcome.codeLength !== undefined) {
          setEmail(address);
          setCodeLength(outcome.codeLength);
          setStep('code');
        }
      }
    } catch {
      setError('網路發生問題，請稍後再試');
    } finally {
      setLoading(false);
    }
  }

  async function verify(value: string) {
    if (redirecting.current) return;
    await verifyFlight(async () => {
      setLoading(true);
      setError(null);
      try {
        const outcome = verifyOutcome(await postJson('/api/auth/verify', { email, code: value }), next);
        if (outcome.kind === 'redirect') {
          // 網址有明確的 ?next= 時回到那裡；否則依身分落地。沒有身分的帳號留在登入頁建組織
          redirecting.current = true;
          window.location.assign(outcome.to);
          return;
        }
        setError(outcome.message);
        // 驗證失敗後清掉輸入的號碼，焦點回到輸入框，讓使用者直接重打
        setCode('');
      } catch {
        setError('網路發生問題，請稍後再試');
      }
      setLoading(false);
      codeInputRef.current?.focus();
    });
  }

  function submitEmail(event: FormEvent) {
    event.preventDefault();
    if (loading) return;
    const problem = emailError(emailInput);
    setEmailInvalid(problem);
    if (problem) {
      emailInputRef.current?.focus();
      return;
    }
    void sendCode(emailInput.trim());
  }

  function submitCode(event: FormEvent) {
    event.preventDefault();
    const problem = codeError(code, codeLength);
    setCodeInvalid(problem);
    if (problem) {
      codeInputRef.current?.focus();
      return;
    }
    void verify(code);
  }

  const description = noIdentity
    ? '你已用 email 驗證登入。'
    : step === 'email'
      ? `輸入 email，我們會寄 ${DEFAULT_CODE_LENGTH} 碼驗證碼給你。`
      : `驗證碼已寄出。請輸入 ${email} 收到的 ${codeLength} 碼驗證碼。`;

  return (
    <AuthPanel title="登入" description={description}>
      {error && (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      {!error && resent && step === 'code' && (
        <Alert role="status">
          <CircleCheckIcon aria-hidden />
          <AlertTitle>已重新寄出驗證碼。</AlertTitle>
        </Alert>
      )}

      {noIdentity ? (
        <OnboardingForm />
      ) : step === 'email' ? (
        <form noValidate onSubmit={submitEmail} className="flex flex-col gap-4">
          <AuthField
            id={EMAIL_ID}
            label="email"
            type="email"
            autoComplete="email"
            // 登入頁只有一件事要做，進頁自動聚焦是使用者預期的行為
            autoFocus
            placeholder="name@example.com"
            value={emailInput}
            error={emailInvalid}
            inputRef={emailInputRef}
            onChange={(event) => setEmailInput(event.target.value)}
            onBlur={() => setEmailInvalid(emailInput === '' ? null : emailError(emailInput))}
          />
          <Button type="submit" disabled={loading} aria-busy={loading || undefined} className="w-full">
            <Busy loading={loading}>
              寄送驗證碼
            </Busy>
          </Button>
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          <form noValidate onSubmit={submitCode} className="flex flex-col gap-4">
            {/* 單一輸入框（frontend-guidance F7）。填滿 codeLength 碼自動送出。不設 maxLength：它會在清理分隔符之前截斷貼上的內容 */}
            <AuthField
              id={CODE_ID}
              label="驗證碼"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              value={code}
              error={codeInvalid}
              inputRef={codeInputRef}
              onChange={(event) => {
                const next = normalizeOtpInput(event.target.value, codeLength);
                setCode(next);
                setCodeInvalid(null);
                if (next.length === codeLength) void verify(next);
              }}
            />
            <Button type="submit" disabled={loading} aria-busy={loading || undefined} className="w-full">
              <Busy loading={loading}>
                登入
              </Busy>
            </Button>
          </form>
          <div className="flex justify-between gap-2">
            <Button type="button" variant="link" disabled={loading || secondsLeft > 0} onClick={() => void sendCode(email, true)}>
              {secondsLeft > 0 ? `${secondsLeft} 秒後可重寄` : '重寄驗證碼'}
            </Button>
            <Button
              type="button"
              variant="link"
              disabled={loading}
              onClick={() => {
                setStep('email');
                setError(null);
                setResent(false);
                setCode('');
                setCodeInvalid(null);
              }}
            >
              改用其他 email
            </Button>
          </div>
        </div>
      )}

      {/* 示範站才有：頁面在正式環境傳 null（#1088） */}
      <DemoAccountNotice accounts={demoAccounts} />
    </AuthPanel>
  );
}
