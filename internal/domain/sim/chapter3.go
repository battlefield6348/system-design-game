package sim

import "system-design-game/internal/domain/component"

var (
	editPost  = Profile{ID: "edit_post", Name: "更新文章", Path: "/posts", Write: true, Method: "PUT"}
	readImage = Profile{ID: "read_image", Name: "看圖片", Path: "/images", Static: true, Weight: 4, Method: "GET"}
	farPost   = Profile{ID: "far_post", Name: "海外讀文章", Path: "/posts", Cacheable: true, FarMS: farMS, Method: "GET"}
	farImage  = Profile{ID: "far_image", Name: "海外看圖片", Path: "/images", Static: true, Weight: 4, FarMS: farMS, Method: "GET"}
)

const farMS = 200 // 海外請求到主機房來回多花的時間

func one(p Profile, rps float64) []Traffic { return []Traffic{{Profile: p, RPS: rps}} }

// 第 3 章：快取與 CDN。讀取超過最大的資料庫 → 快取；快取帶來舊內容與清空的風險；圖片與海外讀者 → 物件儲存、CDN。
// 留言一路增加，結尾寫入逼近資料庫上限，帶出第 4 章。規劃見 DESIGN_MODES.md。
func chapter3() *Level {
	return &Level{
		ID: "3", Mode: Campaign, Title: "第 3 章：快取與 CDN", Summary: "資料庫撐不住所有讀取。用快取擋、把圖片搬走，也要承擔舊內容與快取清空的風險。",
		DurationSec: 1080, GraceSec: 15, StarCost: 1500, StarSat: 0.98,
		Growth:     &Growth{PerHappy: 0.00003, PerUnhappy: 0.005, SlowMS: 500},
		Components: []component.Type{component.TrafficSource, component.LoadBalancer, component.WebServer, component.Cache, component.Database, component.CDN, component.ObjectStorage},
		Checkpoints: []Checkpoint{
			{AtSec: 0, Title: "熱門文章"},
			{AtSec: 240, Title: "改了文章卻沒更新"},
			{AtSec: 420, Title: "快取清空"},
			{AtSec: 660, Title: "文章開始放圖片"},
			{AtSec: 870, Title: "海外讀者"},
		},
		Events: []Event{
			// 熱門文章：讀取超過一台 XL 資料庫（300 rps）
			{AtSec: 0, Message: "年度推薦之後，讀者只增不減。", Traffic: reads(100), Add: []Rule{
				MaxDropRate("read_ok", "讀文章丟棄率 < 1%", readPost.ID, 1),
				MaxLatency("read_fast", "讀文章延遲 < 300ms", readPost.ID, 300),
				MustCompleteAt("read_db", "讀文章要從快取或資料庫查到", readPost.ID, component.Cache, component.Database),
			}},
			{AtSec: 40, Message: "一篇文章爆紅，大家都在讀同一篇。", Forecast: "你有一篇文章正在被瘋狂轉發。", Traffic: reads(100)},
			{AtSec: 110, Message: "爆紅的文章上了各大論壇。", Forecast: "論壇版主準備把那篇文章置頂。", Traffic: reads(120)},
			{AtSec: 170, Message: "讀取量已經超過最大的資料庫。", Forecast: "讀者即將超過每秒 300 人，也就是一台 XL 資料庫的上限。", Traffic: reads(60)},
			// 舊內容：保存時間與更新時清除
			{AtSec: 265, Message: "你開始頻繁修訂文章，讀者抱怨看到的還是舊版。", Forecast: "你準備開始頻繁修訂熱門文章，讀者會想看到最新版。", LeadSec: 40, Traffic: one(editPost, 0.5),
				Add: []Rule{MaxStale("fresh", "讀到舊內容的比例 < 15%", readPost.ID, 15)}},
			{AtSec: 330, Message: "讀者可以留言了。", Forecast: "留言功能即將上線：留言是寫入，快取擋不了，也不能遺失。", Traffic: one(writeComment, 10), Add: []Rule{
				MaxDropRate("write_ok", "留言不可遺失（丟棄率 < 0.1%）", writeComment.ID, 0.1),
				MustCompleteAt("write_db", "留言必須寫進資料庫", writeComment.ID, component.Database),
			}},
			{AtSec: 400, Message: "熱潮稍微退了。", Forecast: "爆紅的熱度開始下降。", Traffic: reads(-120)},
			// 快取清空、資料庫變慢
			{AtSec: 480, Message: "☄️ 快取重啟，裡面的資料全部清空！讀取全部湧向資料庫。", Forecast: "快取即將重啟更新，重啟後裡面是空的，要一段時間才會補滿。",
				LeadSec: 40, Fault: &Fault{Kind: FaultCacheFlush, DurationSec: 40}},
			{AtSec: 535, Message: "夜深了，讀者陸續離開。", Forecast: "快到半夜了。", Traffic: reads(-80)},
			{AtSec: 580, Message: "☄️ 資料庫變慢了！這次沒有任何徵兆。", Fault: &Fault{Kind: FaultSlowDB, DurationSec: 30}},
			// 圖片：很吃伺服器與資料庫，搬到物件儲存
			{AtSec: 690, Message: "文章開始放圖片。圖片又大又多，很吃伺服器和資料庫。", Forecast: "你準備在文章裡放圖片。處理一張圖片，抵得上四次讀文章。", LeadSec: 40, Traffic: one(readImage, 40), Add: []Rule{
				MaxDropRate("image_ok", "圖片丟棄率 < 1%", readImage.ID, 1),
				MustCompleteAt("image_found", "圖片要從 CDN、物件儲存或資料庫取得", readImage.ID, component.CDN, component.ObjectStorage, component.Database),
			}},
			{AtSec: 750, Message: "圖文並茂的文章帶來更多讀者。", Forecast: "有圖的文章特別受歡迎。", Traffic: []Traffic{{readPost, 140}, {readImage, 40}}},
			{AtSec: 810, Message: "留言區越來越熱鬧。", Forecast: "讀者開始在留言區聊起來了。", Traffic: one(writeComment, 40)},
			// 海外：距離只能靠 CDN 解
			{AtSec: 900, Message: "海外讀者來了。他們離主機房很遠，每次來回都多花 200ms。", Forecast: "有人把你的文章翻成外文，海外讀者快來了。距離造成的延遲，加機器也沒有用。", LeadSec: 40,
				Traffic: []Traffic{{farPost, 40}, {farImage, 60}}, Add: []Rule{
					MaxDropRate("far_ok", "海外圖片丟棄率 < 1%", farImage.ID, 1),
					MaxLatency("far_fast", "海外圖片延遲 < 150ms", farImage.ID, 150),
				}},
			{AtSec: 1000, Message: "留言多到資料庫快寫不下了。快取和 CDN 都擋不了寫入。", Forecast: "留言還在增加。寫入只能進資料庫，而資料庫只有一台。", Traffic: one(writeComment, 90)},
		},
	}
}
