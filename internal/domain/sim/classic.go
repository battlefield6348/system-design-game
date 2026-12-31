package sim

import (
	"math/rand"
	"slices"
	"system-design-game/internal/domain/component"
)

// 經典題：所有元件全開，突發事件每場隨機。規劃見 DESIGN_MODES.md。

// allComponents 是引擎目前支援的所有元件；新元件做好後加在這裡，每道經典題同步開放
var allComponents = []component.Type{component.TrafficSource, component.LoadBalancer, component.WebServer, component.Cache, component.Database, component.CDN, component.ObjectStorage, component.MessageQueue, component.Worker, component.APIGateway, component.IDGenerator, component.ExternalAPI}

var (
	redirect   = Profile{ID: "redirect", Name: "跳轉", Path: "/{code}", Cacheable: true, Method: "GET"}
	createLink = Profile{ID: "create_link", Name: "建立短網址", Path: "/links", Write: true, Method: "POST", Ask: &newCode, PullWeight: 1.5}
	// 沒有發號器就用雜湊產生短碼：每次都要先查有沒有重複，撞到再重試，資料庫負擔較重
	newCode = Profile{ID: "new_code", Name: "領短碼", Path: "/ids", Write: true, Query: true, To: []component.Type{component.IDGenerator}, Method: "ASK"}
)

// Randomize 依種子排定這一場的隨機事件；沒有隨機事件的關卡不變
func (l *Level) Randomize(seed int64) {
	if l.random == nil {
		return
	}
	l.Events = append(l.Events, l.random(rand.New(rand.NewSource(seed)))...)
	slices.SortStableFunc(l.Events, func(a, b Event) int {
		switch {
		case a.AtSec < b.AtSec:
			return -1
		case a.AtSec > b.AtSec:
			return 1
		}
		return 0
	})
}

var faultText = map[FaultKind]string{
	FaultCrash:      "☄️ 一台伺服器當機了！",
	FaultSlowDB:     "☄️ 資料庫變慢了！",
	FaultCacheFlush: "☄️ 快取重啟，裡面的資料全部清空！",
	FaultCDNDown:    "☄️ CDN 節點失效，影片請求全部打回源站！",
	FaultDBCrash:    "☄️ 資料庫主機當機了！沒有複本的話，那一片資料暫時讀寫都不行。",
	FaultWorker:     "☄️ 一組 Worker 當機了！",
	FaultIDGen:      "☄️ 發號器當機了！要向它領號碼的請求暫時做不了。",
	FaultExtSlow:    "☄️ 外部服務變慢，有些工作做完了卻等不到回應，只好重來！",
}

// incidentsOf 讓流量暴增和 kinds 裡的故障各出現一次，順序、時間、規模、目標隨機。
// 每 95 秒一個時段，最晚開始 +25 秒、最長 35 秒，事件之間至少留 35 秒恢復。
func incidentsOf(r *rand.Rand, kinds ...FaultKind) []Event {
	evs := []Event{{Message: "☄️ 你的服務登上熱門話題，流量暴增！", Forecast: "你的服務快要登上熱門話題，流量可能暴增。",
		Meteor: &Meteor{Multiplier: 1.6 + 0.6*r.Float64()}}}
	for _, k := range kinds {
		evs = append(evs, Event{Message: faultText[k], Fault: &Fault{Kind: k, Pick: 1 + r.Intn(100)}})
	}
	r.Shuffle(len(evs), func(i, j int) { evs[i], evs[j] = evs[j], evs[i] })
	for i := range evs {
		evs[i].AtSec = float64(80 + 95*i + r.Intn(26))
		dur := float64(20 + r.Intn(16))
		if evs[i].Meteor != nil {
			evs[i].Meteor.DurationSec = dur
		} else {
			evs[i].Fault.DurationSec = dur
		}
	}
	return evs
}

func tinyURL() *Level {
	links := func(get, post float64) []Traffic {
		return []Traffic{{Profile: redirect, RPS: get}, {Profile: createLink, RPS: post}}
	}
	return &Level{
		ID: "tinyurl", Mode: Classic, Title: "短網址", Summary: "跳轉的讀取遠多於建立的寫入。短碼要自己算，還是向發號器領？",
		DurationSec: 540, GraceSec: 15, StarCost: 620, StarSat: 0.98, // 資料庫分片、跟著流量擴充：發號器 ≈ $553、雜湊 ≈ $585；一開始就放滿 ≥ $653
		Growth:     &Growth{PerHappy: 0.00005, PerUnhappy: 0.005, SlowMS: 500},
		Components: allComponents, Cluster: true,
		random: incidents(FaultCrash, FaultSlowDB, FaultCacheFlush, FaultIDGen),
		Events: []Event{
			{AtSec: 0, Message: "短網址服務上線：有人建立短網址，更多人點它跳轉。", Traffic: links(40, 3), Add: []Rule{
				MaxDropRate("redirect_ok", "跳轉丟棄率 < 1%", redirect.ID, 1),
				MaxLatency("redirect_fast", "跳轉延遲 < 200ms", redirect.ID, 200),
				MustCompleteAt("redirect_found", "跳轉要從快取或資料庫查到原網址", redirect.ID, component.Cache, component.Database),
				MaxDropRate("create_ok", "建立短網址不可遺失（丟棄率 < 0.1%）", createLink.ID, 0.1),
				MustCompleteAt("create_db", "短網址必須寫進資料庫", createLink.ID, component.Database),
			}},
			{AtSec: 60, Message: "行銷公司開始用你的短網址。", Forecast: "有行銷公司想用你的短網址發活動。", Traffic: links(50, 3)},
			{AtSec: 150, Message: "社群平台上到處都是你的短網址。", Forecast: "你的短網址開始在社群平台流行。", Traffic: links(50, 4)},
			{AtSec: 250, Message: "電商把簡訊連結全換成你的短網址。", Forecast: "一家電商準備把簡訊連結換成你的短網址。", Traffic: links(60, 4)},
		},
	}
}

var (
	segment   = Profile{ID: "segment", Name: "播放影片", Path: "/videos", Static: true, Weight: 4, Method: "GET"}
	videoInfo = Profile{ID: "video_info", Name: "影片資訊", Path: "/info", Cacheable: true, Method: "GET"}
	upload    = Profile{ID: "upload", Name: "上傳影片", Path: "/uploads", Static: true, Write: true, Weight: 4, Method: "POST"}
)

func video() *Level {
	mix := func(seg, info, up float64) []Traffic {
		return []Traffic{{segment, seg}, {videoInfo, info}, {upload, up}}
	}
	return &Level{
		ID: "video", Mode: Classic, Title: "影音串流（Netflix）", Summary: "影片又大又多，資訊查詢也不少。連 CDN 都可能失效，源站撐得住嗎？",
		DurationSec: 540, GraceSec: 15, StarCost: 610, StarSat: 0.98, // 資料庫分片、跟著流量擴充 ≈ $572；一開始就放滿 ≈ $643
		Growth:     &Growth{PerHappy: 0.00003, PerUnhappy: 0.005, SlowMS: 500},
		Components: allComponents, Cluster: true,
		random: incidents(FaultCrash, FaultSlowDB, FaultCacheFlush, FaultCDNDown),
		Events: []Event{
			{AtSec: 0, Message: "影音平台上線：觀眾先查影片資訊，再一段一段下載影片。", Traffic: mix(60, 30, 2), Add: []Rule{
				MaxDropRate("segment_ok", "播放影片丟棄率 < 1%", segment.ID, 1),
				MaxLatency("segment_fast", "播放影片延遲 < 200ms", segment.ID, 200),
				MustCompleteAt("segment_found", "影片要從 CDN 或物件儲存取得", segment.ID, component.CDN, component.ObjectStorage),
				MaxDropRate("info_ok", "影片資訊丟棄率 < 1%", videoInfo.ID, 1),
				MustCompleteAt("info_found", "影片資訊要從快取或資料庫查到", videoInfo.ID, component.Cache, component.Database),
				MaxDropRate("upload_ok", "上傳不可遺失（丟棄率 < 0.1%）", upload.ID, 0.1),
				MustCompleteAt("upload_saved", "上傳的影片必須存進物件儲存", upload.ID, component.ObjectStorage),
			}},
			{AtSec: 60, Message: "幾位創作者帶著粉絲搬過來了。", Forecast: "有創作者想帶粉絲搬到你的平台。", Traffic: mix(80, 30, 2)},
			{AtSec: 160, Message: "一部影集在你的平台獨家上架。", Forecast: "獨家影集即將上架。", Traffic: mix(100, 40, 2)},
			{AtSec: 280, Message: "影集完結篇，觀眾全部回來追。", Forecast: "影集快播到完結篇了。", Traffic: mix(80, 40, 2)},
		},
	}
}
