// 共有人同意門檻的說明（MIL-226 畫面段）。建約精靈的確認頁與合約詳情頁（草稿）共用。
// 文字由 src/lib/ownership/consent-notice.ts 組好，這裡只排版。不提供聯絡方式、輸入對方 email 的欄位或通知對方的按鈕。
// 上傳共有人同意書的入口由 MIL-227 提供，這一段只放文字。
import { Alert } from 'antd';
import type { ConsentNotice } from '@/lib/ownership/consent-notice';
import styles from './CoOwnerConsentNotice.module.css';

/** 送簽按鈕的 aria-describedby 指向這個 id。同一頁只會有一則說明。 */
export const CO_OWNER_CONSENT_NOTICE_ID = 'co-owner-consent-notice';

export default function CoOwnerConsentNotice({ notice }: { notice: ConsentNotice }) {
  return (
    <div id={CO_OWNER_CONSENT_NOTICE_ID} className={styles.wrap} data-consent-code={notice.code}>
      <Alert
        type="warning"
        showIcon
        title={notice.title}
        description={
          <div className={styles.body}>
            {notice.basis.length > 0 && <p className={styles.line}>{notice.basis.join('')}</p>}
            {notice.gaps.length > 0 && (
              <ul className={styles.group}>
                {notice.gaps.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {notice.who && (
              <>
                <p className={styles.line}>{notice.who.lead}</p>
                {notice.who.candidates.length > 0 && (
                  <ul className={styles.candidates}>
                    {notice.who.candidates.map((candidate) => (
                      <li key={candidate}>{candidate}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {notice.closing && <p className={styles.line}>{notice.closing}</p>}
          </div>
        }
      />
    </div>
  );
}
