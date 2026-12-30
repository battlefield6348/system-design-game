package sim

import "system-design-game/internal/domain/component"

// 第 1 章：一台伺服器＋一台資料庫。整章是一場連續的遊戲：架構一路延續、在舊架構上改，
// 每段情境開頭自動存檔，失敗就帶著當時的架構回到存檔點。規劃見 LEVELS.md。
// 開局只有入口：要放哪些元件、選多大、怎麼接，都由玩家決定。

func reads(rps float64) []Traffic { return []Traffic{{Profile: readPost, RPS: rps}} }

func chapter1() *Level {
	return &Level{
		ID: "1", Mode: Campaign, Title: "第 1 章：個人部落格", Summary: "一台伺服器加一台資料庫。學會拉管線、找瓶頸、換規格。", DurationSec: 1200, GraceSec: 15,
		StarCost: 345, StarSat: 0.92, // 跟著流量提早升降 ≈ $338 / 93.7%；反應太慢掉滿意度；升了不降或全程 XL 太貴
		// 長章節：口碑成長要慢，不然 20 分鐘下來流量會滾太大
		Growth:     &Growth{PerHappy: 0.0002, PerUnhappy: 0.005, SlowMS: 500},
		Components: []component.Type{component.TrafficSource, component.WebServer, component.Database},
		Checkpoints: []Checkpoint{
			{AtSec: 0, Title: "上線"},
			{AtSec: 150, Title: "讀者變多"},
			{AtSec: 390, Title: "網頁變慢"},
			{AtSec: 600, Title: "流量起伏"},
			{AtSec: 900, Title: "上新聞"},
		},
		Events: []Event{
			// 上線：接好管線就撐得住，看清楚球怎麼流
			{AtSec: 0, Message: "你的部落格要上線了，文章存在資料庫裡。", Traffic: reads(2), Add: []Rule{
				MaxDropRate("read_ok", "讀文章丟棄率 < 1%", readPost.ID, 1),
				MaxLatency("read_fast", "讀文章延遲 < 300ms", readPost.ID, 300),
				MustCompleteAt("read_db", "文章存在資料庫，讀文章要查到資料庫", readPost.ID, component.Database),
			}},
			{AtSec: 40, Message: "朋友開始幫你分享文章。", Forecast: "朋友說要幫你分享文章。", Traffic: reads(2)},
			{AtSec: 90, Message: "同學也開始來看你的文章。", Forecast: "你把部落格貼到同學群組了。", Traffic: reads(2)},
			// 讀者變多：一波波爬升，伺服器一路換大（垂直擴充）
			{AtSec: 170, Message: "文章被分享到社群，讀者變多了。", Forecast: "社群上有人在討論你的文章。", Traffic: reads(9)},
			{AtSec: 240, Message: "更多人開始追蹤你的部落格。", Forecast: "追蹤人數正在快速增加。", Traffic: reads(15)},
			{AtSec: 310, Message: "你的文章被整理進熱門懶人包。", Forecast: "有人在整理熱門文章懶人包，你的文章也在名單上。", Traffic: reads(20)},
			// 網頁變慢：伺服器還有餘裕，資料庫先撐不住 → 找出瓶頸
			{AtSec: 420, Message: "系列文開始連載，讀者天天回來看。", Forecast: "你準備開始連載系列文。", Traffic: reads(15)},
			{AtSec: 490, Message: "系列文完結，舊讀者全部回來看。", Forecast: "系列文快完結了，追連載的讀者都在等。", Traffic: reads(15)},
			// 流量起伏：離峰降規格省錢、尖峰前升回來；換規格會停機
			{AtSec: 640, Message: "夜深了，讀者陸續離開。", Forecast: "快到半夜了。", Traffic: reads(-50)},
			{AtSec: 720, Message: "週末到了，讀者比平日還多。", Forecast: "週末快到了，大家有空會來看文章。", Traffic: reads(60)},
			{AtSec: 800, Message: "週末結束，讀者回到平日的量。", Forecast: "週末快結束了。", Traffic: reads(-60)},
			// 上新聞：預告後暴增，熱潮退了要降回
			{AtSec: 960, Message: "☄️ 上新聞了！流量 ×4 持續 30 秒！", Forecast: "記者來信：新聞即將報導你的部落格，流量會暴增 4 倍、持續 30 秒。",
				LeadSec: 25, Meteor: &Meteor{Multiplier: 4, DurationSec: 30}},
			{AtSec: 990, Message: "新聞熱潮退了。"},
			{AtSec: 1060, Message: "新聞帶來不少新讀者留下來。", Forecast: "新聞過後，有些新讀者好像會留下來。", Traffic: reads(30)},
			{AtSec: 1130, Message: "☄️ 電視節目介紹你的部落格！流量 ×2.5 持續 30 秒！", Forecast: "電視台來信：節目會介紹你的部落格，流量會暴增 2.5 倍、持續 30 秒。",
				LeadSec: 25, Meteor: &Meteor{Multiplier: 2.5, DurationSec: 30}},
			{AtSec: 1160, Message: "節目播完了，讀者回到平常的量。"},
		},
	}
}
