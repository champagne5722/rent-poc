---
description: "接受屋主的申請，與屋主簽包租合約，生效後就能轉租。"
---

# 向屋主包租房子

你向屋主承租[租賃單位](../reference/terms.md)，簽[包租合約](../reference/terms.md)。合約生效後，你就能把房子轉租給[承租人](../reference/terms.md)。

適用：包租業者

## 開始前

* 組織已完成[業別](../reference/terms.md)、成員、[專任管理人員](../reference/terms.md)與證書的設定。沒有時，見[設定組織、成員與證書](start.md)。
* 一位要把房子租給你的屋主。申請從屋主用你交給他的連結開始，屋主不能自己發起。
* 房子有[共有人](../reference/terms.md)時，[送簽](../reference/terms.md)前必須備齊[共有人同意書](../reference/terms.md)。規則見[共有物件與共有人同意書](../property/co-ownership.md)。

## 誰跟誰簽約

![屋主與包租業者簽包租合約，包租業者與承租人簽轉租合約](../assets/diagrams/rel-master-lease-biz.svg)

包租合約生效後，你就能轉租。

## 路線圖

![包租業者給連結，屋主上傳謄本並送出申請，業者擬約，屋主先簽，包租合約生效](../assets/diagrams/flow-master-lease.svg)

## 步驟

{% stepper %}
{% step %}
### 產生申請連結並交給屋主

進入「申請」，使用[產生申請連結](../requests/create-link.md)。種類選「住宅包租申請」。連結 7 天有效，平台不寄信，你在系統外把連結交給屋主。

屋主在系統外收到連結後送出申請。屋主送出的時間由屋主決定。屋主送出時，你會收到[站內通知](../reference/terms.md)「收到一份住宅包租申請」，看法見[查看通知](../modules/notifications.md)。這時你能重新產生連結。屋主這時在做什麼，見[把房子租給包租業者](../owner/master-lease.md)。
{% endstep %}
{% step %}
### 接受申請並指派專任管理人員

進入「申請」，使用[接受或不接受申請](../requests/review.md)。只有組織管理員能回覆。接受時，選一位已通過核對的專任管理人員。

你必須在屋主送出後 7 天內回覆，否則申請失效。屋主會收到站內通知「申請已接受」。不接受時，屋主收到「申請未接受」，沒有原因。接受後，申請頁會列出受託的租賃單位。
{% endstep %}
{% step %}
### 為每個租賃單位擬包租合約

進入「申請」，使用[建立合約與審閱期](../contracts/drafting.md)。在每個租賃單位列按「擬定包租合約」，各擬一份包租合約。

住宅包租合約的[審閱期](../reference/terms.md)，不擋線上送簽，[交付日](../reference/terms.md)能選填。
{% endstep %}
{% step %}
### 請屋主備齊共有人同意書（房子有共有人時）

共有人同意書由屋主備齊。你接受申請後，屋主就能備齊。共有人同意不擋[擬約](../reference/terms.md)，送簽前必須備齊。

平台人工核對同意書，時間不固定。這時你能先處理擬約。核對通過且達到門檻，你就能送簽。屋主怎麼備齊，見[出租共有的房子](../owner/co-owned.md)。
{% endstep %}
{% step %}
### 送簽並簽署包租合約

從「案件」打開合約，使用[線上簽署](../nodes/signing-online.md)。順序是屋主、專任管理人員、你。選紙本簽署時，見[紙本簽署](../nodes/signing-paper.md)。

你必須在接受申請後 30 天內送簽，否則申請失效。送簽後，[點點簽](../reference/terms.md)會寄簽署通知給輪到的人。

屋主與專任管理人員簽署的時間不固定。簽署進度沒有站內通知。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看進度。全部簽完，包租案件的狀態變成「生效中」。申請含一個租賃單位時，申請變成「已完成」。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 屋主看到「連結無效或已失效，請向業者索取新的連結」。申請還是「待屋主確認」時，你重新產生連結，見[產生申請連結](../requests/create-link.md)。
* 你逾期沒有接受或送簽，申請失效。你建立新申請，再把新連結交給屋主。
* 建案被擋下，原因是沒有[可簽章](../reference/terms.md)的專任管理人員。你先完成專任管理人員的核對，見[設定組織、成員與證書](start.md)。
* 擬約被擋下，原因是屋主還沒同意申請送出者資料告知。屋主同意後，你就能擬約。
* 申請含多個租賃單位，而你不為某些單位擬約。申請會停在「已接受」，你在申請頁使用「結束申請」收尾。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

包租合約生效後，你就能轉租。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>把房子轉租給承租人</strong></td><td>建立轉租案件，與承租人簽轉租合約</td><td><a href="sublease.md">sublease.md</a></td></tr><tr><td><strong>處理租期中到退租的事務</strong></td><td>包租期間的到期通知與結案</td><td><a href="tenancy.md">tenancy.md</a></td></tr></tbody></table>

## 相關文章

* [我是代管或包租業者](README.md)
* [設定組織、成員與證書](start.md)
* [一份合約從開始到結束](../overview/lifecycle.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
