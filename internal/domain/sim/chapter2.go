package sim

import "system-design-game/internal/domain/component"

// 第 2 章：多台伺服器。流量超過一台 XL 的上限，靠負載平衡器水平擴充；之後練習不停機升級與備援。
// 流量全程不超過一台 XL 資料庫（300 rps），只用本章元件就能過關。規劃見 DESIGN_MODES.md。
func chapter2() *Level {
	return &Level{
		ID: "2", Mode: Campaign, Title: "第 2 章：多台伺服器", Summary: "一台機器有極限。用負載平衡器分流，撐過升級與當機。",
		DurationSec: 900, GraceSec: 15, StarCost: 1000, StarSat: 0.98, // 跟著流量加減台數並留備援 ≈ $978 / 98.6%；一開始就放滿 ≈ $1404
		Growth:     &Growth{PerHappy: 0.00005, PerUnhappy: 0.005, SlowMS: 500},
		Components: []component.Type{component.TrafficSource, component.LoadBalancer, component.WebServer, component.Database},
		Checkpoints: []Checkpoint{
			{AtSec: 0, Title: "一台不夠用"},
			{AtSec: 210, Title: "不停機升級"},
			{AtSec: 450, Title: "一台當機"},
			{AtSec: 690, Title: "資料庫快撐不住"},
		},
		Events: []Event{
			{AtSec: 0, Message: "部落格紅了，讀者一開站就湧進來。", Traffic: reads(60), Add: []Rule{
				MaxDropRate("read_ok", "讀文章丟棄率 < 1%", readPost.ID, 1),
				MaxLatency("read_fast", "讀文章延遲 < 300ms", readPost.ID, 300),
				MustCompleteAt("read_db", "文章存在資料庫，讀文章要查到資料庫", readPost.ID, component.Database),
			}},
			{AtSec: 40, Message: "其他部落客開始轉載你的文章。", Forecast: "幾位部落客來信，想轉載你的文章。", Traffic: reads(50)},
			{AtSec: 100, Message: "搜尋引擎把你排到第一頁。", Forecast: "你的文章在搜尋結果裡一直往上爬。", Traffic: reads(60)},
			{AtSec: 160, Message: "讀者多到一台最大的伺服器也裝不下了。", Forecast: "讀者即將超過每秒 200 人，也就是一台 XL 伺服器的上限。", Traffic: reads(50)},
			// 不停機升級：離峰、尖峰都要調整容量，一次只動一台
			{AtSec: 250, Message: "夜深了，讀者陸續離開。", Forecast: "快到半夜了。", Traffic: reads(-110)},
			{AtSec: 340, Message: "早上通勤時間，讀者全部回來了。", Forecast: "天快亮了，通勤的讀者會一起回來。", LeadSec: 40, Traffic: reads(130)},
			// 一台當機：第一次有預告，第二次沒有
			{AtSec: 510, Message: "☄️ 一台伺服器當機了！30 秒後才會恢復。", Forecast: "機房回報：流量最大的那台伺服器硬體異常，隨時可能當機。",
				LeadSec: 40, Fault: &Fault{Kind: FaultCrash, DurationSec: 30}},
			{AtSec: 540, Message: "故障的伺服器恢復了。"},
			{AtSec: 620, Message: "☄️ 又一台伺服器當機了！這次沒有任何徵兆。", Fault: &Fault{Kind: FaultCrash, DurationSec: 30}},
			{AtSec: 650, Message: "故障的伺服器恢復了。"},
			// 資料庫快撐不住：加伺服器也沒用 → 帶出第 3 章的快取
			{AtSec: 720, Message: "你的部落格登上年度推薦名單。", Forecast: "年度推薦名單即將公布，你也入圍了。", Traffic: reads(30)},
			{AtSec: 800, Message: "每一次讀文章都要查資料庫，資料庫快到上限了。", Forecast: "讀者還在增加。伺服器可以一直加，但資料庫只有一台。", Traffic: reads(20)},
		},
	}
}
