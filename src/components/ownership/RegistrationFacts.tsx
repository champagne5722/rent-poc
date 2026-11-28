import { REGISTRATION_LABELS, REGISTRATION_NOT_RECORDED } from '@/lib/ownership/messages';
import { formatRegistrationDate, formatRegistrationReason } from '@/lib/ownership/roster-form';
import type { RegistrationReason } from '@/lib/ownership/roster';
import styles from './RegistrationFacts.module.css';

// 所有權部一列的登記日期、原因發生日期、登記原因（MIL-237 畫面段）。審核台與屋主的物件頁共用。
// 登記日期與原因發生日期並列，標題用謄本上的名稱。文字不說明哪一個日期是所有權變動的日期。
// showUnrecorded 為 true：三項都顯示，沒有值寫「未記錄」。為 false：只顯示有值的項目，沒有任何值時整塊不畫，不寫「未記錄」。

export interface RegistrationFactsProps {
  registeredOn: string | null | undefined;
  causeOccurredOn: string | null | undefined;
  reason: RegistrationReason | null | undefined;
  reasonOther: string | null | undefined;
  showUnrecorded: boolean;
  /** 第 n 列。用在 dl 的可存取名稱，讀螢幕閱讀器時分得出是哪一列。 */
  rowNo?: number;
}

export default function RegistrationFacts({ registeredOn, causeOccurredOn, reason, reasonOther, showUnrecorded, rowNo }: RegistrationFactsProps) {
  const items = [
    { key: 'registered', label: REGISTRATION_LABELS.registeredOn, has: Boolean(registeredOn), text: formatRegistrationDate(registeredOn) },
    { key: 'cause', label: REGISTRATION_LABELS.causeOccurredOn, has: Boolean(causeOccurredOn), text: formatRegistrationDate(causeOccurredOn) },
    { key: 'reason', label: REGISTRATION_LABELS.reason, has: Boolean(reason), text: formatRegistrationReason(reason, reasonOther) },
  ].filter((item) => showUnrecorded || item.has);
  if (items.length === 0) return null;

  return (
    <dl className={styles.facts} aria-label={rowNo === undefined ? undefined : `第 ${rowNo} 列的登記資料`}>
      {items.map((item) => (
        <div key={item.key} className={styles.item}>
          <dt className={styles.term}>{item.label}</dt>
          <dd className={item.text === REGISTRATION_NOT_RECORDED ? styles.unrecorded : styles.value}>{item.text}</dd>
        </div>
      ))}
    </dl>
  );
}
