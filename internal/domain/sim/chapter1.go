package sim

import "system-design-game/internal/domain/component"

// 第 1 章：一台伺服器＋一台資料庫。每一小關只多一個概念，規劃見 LEVELS.md。
// 開局只有入口：要放哪些元件、選多大、怎麼接，都由玩家決定。

var ch1Components = []component.Type{component.TrafficSource, component.WebServer, component.Database}

func ch1Rules() []Rule {
	return []Rule{
		MaxDropRate("read_ok", "讀文章丟棄率 < 1%", readPost.ID, 1),
		MaxLatency("read_fast", "讀文章延遲 < 300ms", readPost.ID, 300),
		MustCompleteAt("read_db", "文章存在資料庫，讀文章要查到資料庫", readPost.ID, component.Database),
	}
}

func reads(rps float64) []Traffic { return []Traffic{{Profile: readPost, RPS: rps}} }

func ch1(id, title string, dur, starCost float64, events ...Event) *Level {
	events[0].Add = append(ch1Rules(), events[0].Add...)
	return &Level{
		ID: id, Title: title, DurationSec: dur, GraceSec: 15,
		StarCost: starCost, StarSat: 0.9,
		Growth:     &Growth{PerHappy: 0.001, PerUnhappy: 0.005, SlowMS: 500},
		Components: ch1Components,
		Events:     events,
	}
}

func chapter1() []*Level {
	return []*Level{
		// 1-1：只要接好管線就會過；流量分幾波慢慢變多，S/S 一路撐得住，讓玩家看清楚球怎麼流
		ch1("1-1", "1-1 上線", 180, 11,
			Event{AtSec: 0, Message: "你的部落格要上線了，文章存在資料庫裡。", Traffic: reads(2)},
			Event{AtSec: 50, Message: "朋友開始幫你分享文章。", Forecast: "朋友說要幫你分享文章。", Traffic: reads(2)},
			Event{AtSec: 100, Message: "同學也開始來看你的文章。", Forecast: "你把部落格貼到同學群組了。", Traffic: reads(2)},
			Event{AtSec: 140, Message: "有篇文章被朋友的朋友轉貼了。", Forecast: "朋友的朋友好像也在看你的文章。", Traffic: reads(2)},
		),
		// 1-2：流量一波波爬升，伺服器 S → M → L 一路換上去
		ch1("1-2", "1-2 讀者變多", 240, 38,
			Event{AtSec: 0, Message: "文章開始有固定讀者。", Traffic: reads(5)},
			Event{AtSec: 40, Message: "文章被分享到社群，讀者變多了。", Forecast: "社群上有人在討論你的文章。", Traffic: reads(10)},
			Event{AtSec: 100, Message: "更多人開始追蹤你的部落格。", Forecast: "追蹤人數正在快速增加。", Traffic: reads(15)},
			Event{AtSec: 160, Message: "你的文章被整理進熱門懶人包。", Forecast: "有人在整理熱門文章懶人包，你的文章也在名單上。", Traffic: reads(20)},
		),
		// 1-3：瓶頸輪流出現：先是資料庫（伺服器很閒但很慢），再來換伺服器，最後兩邊都要顧
		ch1("1-3", "1-3 網頁變慢", 240, 42,
			Event{AtSec: 0, Message: "讀者穩定成長中。", Traffic: reads(8)},
			Event{AtSec: 40, Message: "新文章很受歡迎，讀者變多了。", Forecast: "你剛發了一篇新文章，看起來會很受歡迎。", Traffic: reads(15)},
			Event{AtSec: 100, Message: "讀者還在增加。", Forecast: "讀者持續增加中。", Traffic: reads(12)},
			Event{AtSec: 160, Message: "系列文完結，舊讀者全部回來看。", Forecast: "你的系列文快完結了，追連載的讀者都在等。", Traffic: reads(20)},
		),
		// 1-4：兩次尖峰離峰：尖峰前升、過後降才省得到錢；換規格會停機
		ch1("1-4", "1-4 流量起伏", 300, 62,
			Event{AtSec: 0, Message: "平日的讀者量。", Traffic: reads(12)},
			Event{AtSec: 40, Message: "晚上是閱讀尖峰，讀者大量湧入。", Forecast: "快到晚上的閱讀尖峰了。", Traffic: reads(30)},
			Event{AtSec: 110, Message: "夜深了，讀者陸續離開。", Forecast: "尖峰快結束了。", Traffic: reads(-30)},
			Event{AtSec: 170, Message: "週末到了，讀者比平日晚上還多。", Forecast: "週末快到了，大家有空會來看文章。", Traffic: reads(40)},
			Event{AtSec: 240, Message: "週末結束，讀者回到平日的量。", Forecast: "週末快結束了。", Traffic: reads(-40)},
		),
		// 1-5：兩次上新聞：預告後暴增，熱潮退了要降回
		ch1("1-5", "1-5 上新聞", 300, 72,
			Event{AtSec: 0, Message: "部落格穩定經營中。", Traffic: reads(20)},
			Event{AtSec: 80, Message: "☄️ 上新聞了！流量 ×4 持續 30 秒！", Forecast: "記者來信：新聞即將報導你的部落格，流量會暴增 4 倍、持續 30 秒。",
				LeadSec: 25, Meteor: &Meteor{Multiplier: 4, DurationSec: 30}},
			Event{AtSec: 110, Message: "新聞熱潮退了。"},
			Event{AtSec: 220, Message: "☄️ 電視節目介紹你的部落格！流量 ×3 持續 30 秒！", Forecast: "電視台來信：節目會介紹你的部落格，流量會暴增 3 倍、持續 30 秒。",
				LeadSec: 25, Meteor: &Meteor{Multiplier: 3, DurationSec: 30}},
			Event{AtSec: 250, Message: "節目播完了，讀者回到平常的量。"},
		),
		// 1-6：綜合：上線、成長、上新聞、退燒全部來一次
		ch1("1-6", "1-6 綜合：爆紅", 300, 125,
			Event{AtSec: 0, Message: "新的部落格要上線了，這次一切由你決定。", Traffic: reads(3)},
			Event{AtSec: 50, Message: "文章被分享到社群，讀者變多了。", Forecast: "社群上有人在討論你的文章。", Traffic: reads(12)},
			Event{AtSec: 110, Message: "文章被大型論壇轉貼，讀者大量湧入。", Forecast: "大型論壇上有人開始轉貼你的文章。", Traffic: reads(35)},
			Event{AtSec: 170, Message: "☄️ 上新聞了！流量 ×3 持續 30 秒！", Forecast: "記者來信：新聞即將報導你的部落格，流量會暴增 3 倍、持續 30 秒。",
				LeadSec: 25, Meteor: &Meteor{Multiplier: 3, DurationSec: 30}},
			Event{AtSec: 230, Message: "熱潮退了，讀者還在。", Forecast: "新聞熱度正在下降。"},
		),
	}
}
