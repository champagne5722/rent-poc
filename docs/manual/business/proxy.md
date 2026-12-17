---
description: "屋主不上線時，由你建立代辦申請，屋主用連結確認一次，申請就往下走。"
---

# 替屋主建立代辦申請

屋主不上線時，你替屋主建立[代辦申請](../reference/terms.md)。屋主用你交給他的連結確認一次，不必註冊，申請就往下走。

適用：代管業者、包租業者

## 開始前

* 組織已完成[業別](../reference/terms.md)、成員、[專任管理人員](../reference/terms.md)與證書的設定。沒有時，見[設定組織、成員與證書](start.md)。
* 你的角色是管理員或業務人員。唯讀成員只能看進度。
* 屋主的姓名、房子的地址與[建號](../reference/terms.md)，以及一份第二類[謄本](../reference/terms.md)的檔案。
* 房子有[共有人](../reference/terms.md)時，[共有人同意書](../reference/terms.md)只有屋主能上傳。代辦申請的屋主沒有帳號，這種物件請屋主自己送出申請。規則見[共有物件與共有人同意書](../property/co-ownership.md)。

## 路線圖

![業者建立代辦申請，屋主確認，平台核對後送出，雙方紙本簽章，屋主確認合約](../assets/diagrams/flow-proxy.svg)

## 步驟

{% stepper %}
{% step %}
### 建立代辦申請並產生確認連結

進入「申請」，使用[建立代辦申請](../requests/proxy-create.md)。申請的種類是[委託管理申請](../reference/terms.md)或[住宅包租申請](../reference/terms.md)。

物件資料屋主確認後才算登錄，確認前不佔建號。謄本必須傳完，才會產生[確認連結（代辦申請）](../reference/terms.md)。業者代傳不代表屋主同意個資告知。屋主確認後，平台才把謄本轉成屋主的謄本送核對。

確認連結只顯示一次。連結 7 天有效，平台不寄信，你在系統外把連結交給屋主。

屋主在 7 天內確認，時間由屋主決定。屋主確認後，平台人工核對謄本，目標是 1 個工作日內完成。通過後，系統替屋主送出申請。你會收到一則[站內通知](../reference/terms.md)，看法見[查看通知](../modules/notifications.md)。標題依申請的種類而定。核對期間，你能在申請的進度頁查看標籤。屋主這時在做什麼，見[請業者代辦申請](../owner/proxy.md)。
{% endstep %}
{% step %}
### 接受申請並擬約

申請送出後，進入「申請」，使用[接受或不接受申請](../requests/review.md)。接受後[擬約](../reference/terms.md)，做法與一般申請相同。委託管理申請見[接受屋主的委託](mandate.md)，住宅包租申請見[向屋主包租房子](master-lease.md)。

委託管理申請的屋主聯絡資料，業者不能代填，由屋主補填。屋主怎麼填，見[請業者代辦申請](../owner/proxy.md)。

屋主確認時沒有填聯絡資料時，你請屋主補填。補填連結在系統外交給屋主。屋主補填後，連結立刻失效。做法見[建立代辦申請](../requests/proxy-create.md)。
{% endstep %}
{% step %}
### 用紙本簽署並請屋主確認

從「案件」打開合約，使用[紙本簽署](../nodes/signing-paper.md)。[代辦帳號](../reference/terms.md)的屋主沒有信箱，兩種申請都只能用紙本簽署。列印合約，雙方簽章，上傳掃描檔。再把確認連結在系統外交給屋主。

屋主確認的時間不固定。屋主沒有帳號，你不會收到通知。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看狀態。屋主的確認不是電子簽章。全部確認後，合約生效。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 屋主看到「連結無效或已失效，請向業者索取新的連結」。你在進度頁重發連結，連結只顯示一次。
* 平台核對謄本沒通過。你重新建立代辦申請，屋主再確認一次。
* 畫面顯示「這位屋主沒有帳號，請改用紙本簽署」。你改選紙本簽署。
* 屋主否認申請內容，連結隨即失效。你重新建立代辦申請。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

合約生效後，依申請的種類繼續。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>替屋主出租房子</strong></td><td>委託管理合約生效後，擬租賃合約</td><td><a href="managed-lease.md">managed-lease.md</a></td></tr><tr><td><strong>把房子轉租給承租人</strong></td><td>住宅包租合約生效後，與承租人簽轉租合約</td><td><a href="sublease.md">sublease.md</a></td></tr></tbody></table>

## 相關文章

* [我是代管或包租業者](README.md)
* [設定組織、成員與證書](start.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
