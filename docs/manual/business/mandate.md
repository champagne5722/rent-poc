---
description: "接受屋主的申請，擬委託管理合約並送簽，三方簽完後委託生效。"
---

# 接受屋主的委託

你接受屋主的申請，擬[委託管理合約](../reference/terms.md)並[送簽](../reference/terms.md)。三方簽完，委託就生效，你就能替屋主出租房子。

適用：代管業者

## 開始前

* 組織已完成[業別](../reference/terms.md)、成員、[專任管理人員](../reference/terms.md)與證書的設定。沒有時，見[設定組織、成員與證書](start.md)。
* 一位要委託你的屋主。申請從屋主用你交給他的連結開始，屋主不能自己發起。
* 房子有[共有人](../reference/terms.md)時，[送簽](../reference/terms.md)前必須備齊[共有人同意書](../reference/terms.md)。規則見[共有物件與共有人同意書](../property/co-ownership.md)。

## 誰跟誰簽約

![代管業者受屋主委託管理，屋主與承租人簽租賃合約](../assets/diagrams/rel-managed-biz.svg)

委託管理合約生效後，你就能替屋主出租房子。

## 路線圖

![委託管理的路線圖：屋主送出申請，業者擬約送簽，三方簽完後委託生效](../assets/diagrams/flow-mandate.svg)

## 步驟

{% stepper %}
{% step %}
### 產生申請連結並交給屋主

進入「申請」，使用[產生申請連結](../requests/create-link.md)。種類選「委託管理申請」。連結 7 天有效，平台不寄信，你在系統外把連結交給屋主。

屋主在 7 天內開連結並送出申請，時間由屋主決定。屋主送出時，你會收到[站內通知](../reference/terms.md)「收到一份委託管理申請」，看法見[查看通知](../modules/notifications.md)。這時你能重新產生連結。屋主這時在做什麼，見[委託代管業者出租房子](../owner/managed.md)。
{% endstep %}
{% step %}
### 接受申請並指派專任管理人員

進入「申請」，使用[接受或不接受申請](../requests/review.md)。只有組織管理員能回覆。接受時，選一位已通過核對的專任管理人員。

你必須在屋主送出後 7 天內回覆，否則申請失效。屋主會收到站內通知「申請已接受」。不接受時，屋主收到「申請未接受」，沒有原因。
{% endstep %}
{% step %}
### 擬委託管理合約

進入「申請」，使用[建立合約與審閱期](../contracts/drafting.md)，擬委託管理合約。

送簽前，屋主必須填完[委託人](../reference/terms.md)資料，業者不能代填。草稿建好而資料未填時，平台會自動寄站內通知給屋主。你不必自己通知。

屋主填寫的時間不固定。你不會收到通知。這時你能先完成其他欄位。屋主怎麼填，見[委託代管業者出租房子](../owner/managed.md)。
{% endstep %}
{% step %}
### 請屋主備齊共有人同意書（房子有共有人時）

共有人同意書由屋主備齊。你接受申請後，屋主就能備齊。共有人同意不擋[擬約](../reference/terms.md)，送簽前必須備齊。

平台人工核對同意書，時間不固定。這時你能先處理擬約。核對通過且達到門檻，你就能送簽。未達門檻時，送簽前的檢查會擋下，請與屋主確認。屋主怎麼備齊，見[出租共有的房子](../owner/co-owned.md)。
{% endstep %}
{% step %}
### 交付合約全文並送簽

進入「合約」，使用[建立合約與審閱期](../contracts/drafting.md)，記錄[交付日](../reference/terms.md)。

委託管理合約的[審閱期](../reference/terms.md)，是交付日之後至少三個[曆日](../reference/terms.md)，交付日不算。審閱期滿，進入「合約」，使用[線上簽署](../nodes/signing-online.md)送簽。選紙本簽署時，審閱期不擋送簽，見[紙本簽署](../nodes/signing-paper.md)。規則見[一份合約從開始到結束](../overview/lifecycle.md)。

你必須在接受申請後 30 天內送簽，否則申請失效。送簽後，[點點簽](../reference/terms.md)會寄簽署通知給輪到的人。
{% endstep %}
{% step %}
### 簽署委託管理合約

進入「合約」，使用[線上簽署](../nodes/signing-online.md)。順序是屋主、專任管理人員、你。

屋主與專任管理人員簽署的時間不固定。簽署進度沒有站內通知。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看進度。全部簽完，委託管理案件變成「生效中」，申請變成「已完成」。屋主簽署的做法，見[委託代管業者出租房子](../owner/managed.md)。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 屋主看到「連結無效或已失效，請向業者索取新的連結」。申請還是「待屋主確認」時，你重新產生連結，見[產生申請連結](../requests/create-link.md)。
* 你逾期沒有接受或送簽，申請失效。你建立新申請，再把新連結交給屋主。
* 送簽被擋下，原因是委託人資料沒填。屋主補填後，你就能送簽。
* 送簽被擋下，原因是共有人的同意未達門檻。屋主補上同意書後，你就能送簽。
* 接受時沒有專任管理人員可指派。你先完成專任管理人員的核對，見[設定組織、成員與證書](start.md)。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

委託管理合約生效後，你就能替屋主出租房子。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>替屋主出租房子</strong></td><td>在物件上建立租賃案件，擬租賃合約</td><td><a href="managed-lease.md">managed-lease.md</a></td></tr><tr><td><strong>處理租期中到退租的事務</strong></td><td>委託期間的點交、修繕與終止委託</td><td><a href="tenancy.md">tenancy.md</a></td></tr></tbody></table>

## 相關文章

* [我是代管或包租業者](README.md)
* [設定組織、成員與證書](start.md)
* [一份合約從開始到結束](../overview/lifecycle.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
