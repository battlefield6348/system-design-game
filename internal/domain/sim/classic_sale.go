package sim

import "system-design-game/internal/domain/component"

// 經典題：限時搶購。規劃見 DESIGN_MODES.md。

var (
	viewItem  = Profile{ID: "view_item", Name: "看商品", Path: "/items", Cacheable: true, Hot: 0.8, Method: "GET"}
	reserve   = Profile{ID: "reserve", Name: "扣庫存", Path: "/stock", Write: true, Hot: 1, InMemory: true, Query: true, To: []component.Type{component.Cache}, Method: "ASK"}
	checkPaid = Profile{ID: "check_paid", Name: "查有沒有扣過款", Path: "/paid", Write: true, InMemory: true, Query: true, To: []component.Type{component.Cache, component.Database}, Method: "ASK"}
	charge    = Profile{ID: "charge", Name: "扣款", Path: "/charge", Write: true, Async: true, To: []component.Type{component.ExternalAPI}, Ask: &checkPaid, Method: "JOB"}
	// 大家搶同一件商品：庫存沒先在快取扣，就得在資料庫鎖住同一筆排隊
	buy    = Profile{ID: "buy", Name: "下單", Path: "/orders", Write: true, Hot: 1, Method: "POST", Ask: &reserve, PullWeight: 2.5, Job: &charge, Fan: 1, SyncMS: 1500}
	botBuy = Profile{ID: "bot_buy", Name: "機器人下單", Path: "/orders", Write: true, Hot: 1, Bot: true, Method: "POST", Ask: &reserve, PullWeight: 2.5}
)

func flashSale() *Level {
	mix := func(view, order, bot float64) []Traffic {
		return []Traffic{{viewItem, view}, {buy, order}, {botBuy, bot}}
	}
	return &Level{
		ID: "sale", Mode: Classic, Title: "限時搶購", Summary: "開賣那一刻，買家和機器人一起湧入，全都搶同一件商品。金流商還可能變慢。",
		DurationSec: 540, GraceSec: 15, StarCost: 1050, StarSat: 0.98, // 跟著流量擴充 ≈ $967；一開始就放滿 ≈ $1522
		Growth:     &Growth{PerHappy: 0.00003, PerUnhappy: 0.005, SlowMS: 800},
		Components: allComponents, Cluster: true,
		random: incidents(FaultCrash, FaultCacheFlush, FaultDBCrash, FaultExtSlow),
		Events: []Event{
			{AtSec: 0, Message: "搶購網站上線：大家先逛商品，偶爾下單。扣款要透過外部的金流商。", Traffic: []Traffic{{viewItem, 40}, {buy, 3}}, Add: []Rule{
				MaxDropRate("view_ok", "看商品丟棄率 < 1%", viewItem.ID, 1),
				MaxLatency("view_fast", "看商品延遲 < 300ms", viewItem.ID, 300),
				MustCompleteAt("view_found", "商品要從快取或資料庫取得", viewItem.ID, component.Cache, component.Database),
				MaxDropRate("buy_ok", "訂單不可遺失（丟棄率 < 0.1%）", buy.ID, 0.1),
				MaxLatency("buy_fast", "下單要在 800ms 內回應", buy.ID, 800),
				MustCompleteAt("buy_saved", "訂單必須寫進資料庫", buy.ID, component.Database),
				MustCompleteAt("charge_sent", "扣款要由外部服務（金流商）完成", charge.ID, component.ExternalAPI),
				JobWithin("charge_fast", "扣款要在 30 秒內完成", charge.ID, 30),
				MaxDropRate("charge_ok", "扣款不可遺失（丟棄率 < 0.1%）", charge.ID, 0.1),
				MaxDuplicate("charge_once", "不可重複扣款（< 1%）", charge.ID, 1),
			}},
			{AtSec: 60, Message: "預購頁面開放，大家先來看商品。", Forecast: "預購頁面要開放了。", Traffic: mix(40, 2, 0)},
			{AtSec: 150, Message: "開賣！買家和搶購機器人同時湧入。", Forecast: "第一波開賣倒數。聽說有人準備了搶購機器人，持續一分鐘。", LeadSec: 40, Traffic: mix(100, 30, 300)},
			{AtSec: 210, Message: "第一波賣完了。", Traffic: mix(-100, -30, -300)},
			{AtSec: 330, Message: "第二波開賣，人更多了！", Forecast: "第二波開賣倒數，這次的機器人更多，持續一分鐘。", LeadSec: 40, Traffic: mix(140, 40, 450)},
			{AtSec: 390, Message: "第二波也賣完了。", Traffic: mix(-140, -40, -450)},
			{AtSec: 450, Message: "沒搶到的人回來看補貨。", Forecast: "沒搶到的人在等補貨消息。", Traffic: mix(40, 3, 0)},
		},
	}
}
