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
		// 1-1：只要接好管線就會過；第二波流量讓玩家看到球變多
		ch1("1-1", "1-1 上線", 90, 6,
			Event{AtSec: 0, Message: "你的部落格要上線了，文章存在資料庫裡。", Traffic: reads(2)},
			Event{AtSec: 50, Message: "朋友開始幫你分享文章。", Forecast: "朋友說要幫你分享文章。", Traffic: reads(3)},
		),
		// 1-2：流量爬到 S 撐不住 → 換伺服器規格
		ch1("1-2", "1-2 讀者變多", 150, 27,
			Event{AtSec: 0, Message: "文章開始有固定讀者。", Traffic: reads(5)},
			Event{AtSec: 40, Message: "文章被分享到社群，讀者變多了。", Forecast: "社群上有人在討論你的文章。", Traffic: reads(15)},
			Event{AtSec: 90, Message: "更多人開始追蹤你的部落格。", Forecast: "追蹤人數正在快速增加。", Traffic: reads(25)},
		),
		// 1-3：流量落在「伺服器 M 撐得住、資料庫 S 撐不住」→ 只升伺服器沒用，瓶頸在資料庫
		ch1("1-3", "1-3 網頁變慢", 150, 25,
			Event{AtSec: 0, Message: "讀者穩定成長中。", Traffic: reads(8)},
			Event{AtSec: 40, Message: "新文章很受歡迎，讀者變多了。", Forecast: "你剛發了一篇新文章，看起來會很受歡迎。", Traffic: reads(15)},
			Event{AtSec: 90, Message: "讀者還在增加。", Forecast: "讀者持續增加中。", Traffic: reads(10)},
		),
		// 1-4：尖峰過了要降規格才省得到錢；換規格會停機
		ch1("1-4", "1-4 流量起伏", 180, 35,
			Event{AtSec: 0, Message: "平日的讀者量。", Traffic: reads(12)},
			Event{AtSec: 40, Message: "晚上是閱讀尖峰，讀者大量湧入。", Forecast: "快到晚上的閱讀尖峰了。", Traffic: reads(35)},
			Event{AtSec: 110, Message: "夜深了，讀者陸續離開。", Forecast: "尖峰快結束了。", Traffic: reads(-35)},
		),
		// 1-5：預告後暴增 30 秒，之後恢復
		ch1("1-5", "1-5 上新聞", 180, 40,
			Event{AtSec: 0, Message: "部落格穩定經營中。", Traffic: reads(20)},
			Event{AtSec: 80, Message: "☄️ 上新聞了！流量 ×4 持續 30 秒！", Forecast: "記者來信：新聞即將報導你的部落格，流量會暴增 4 倍、持續 30 秒。",
				LeadSec: 25, Meteor: &Meteor{Multiplier: 4, DurationSec: 30}},
			Event{AtSec: 110, Message: "新聞熱潮退了。"},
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
