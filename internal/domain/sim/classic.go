package sim

import (
	"math/rand"
	"slices"
	"system-design-game/internal/domain/component"
)

// 經典題：所有元件全開，突發事件每場隨機。規劃見 DESIGN_MODES.md。

// allComponents 是引擎目前支援的所有元件；新元件做好後加在這裡，每道經典題同步開放
var allComponents = []component.Type{component.TrafficSource, component.LoadBalancer, component.WebServer, component.Cache, component.Database}

var (
	redirect   = Profile{ID: "redirect", Name: "跳轉", Path: "/{code}", Cacheable: true, Method: "GET"}
	createLink = Profile{ID: "create_link", Name: "建立短網址", Path: "/links", Write: true, Method: "POST"}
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

// randomIncidents 讓四種突發事件各出現一次，順序、時間、規模、目標隨機。
// 每 95 秒一個時段，最晚開始 +25 秒、最長 35 秒，事件之間至少留 35 秒恢復。
func randomIncidents(r *rand.Rand) []Event {
	evs := []Event{
		{Message: "☄️ 有支影片放了你的短網址，流量暴增！", Forecast: "有支熱門影片即將放上你的短網址，流量可能暴增。",
			Meteor: &Meteor{Multiplier: 1.6 + 0.6*r.Float64()}},
		{Message: "☄️ 一台伺服器當機了！", Fault: &Fault{Kind: FaultCrash, Pick: 1 + r.Intn(100)}},
		{Message: "☄️ 資料庫變慢了！", Fault: &Fault{Kind: FaultSlowDB}},
		{Message: "☄️ 快取重啟，裡面的資料全部清空！", Fault: &Fault{Kind: FaultCacheFlush}},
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
		ID: "tinyurl", Mode: Classic, Title: "短網址", Summary: "跳轉的讀取遠多於建立的寫入。撐過四種隨機突發事件。",
		DurationSec: 480, GraceSec: 15, StarCost: 650, StarSat: 0.98, // 跟著流量擴充 ≈ $607；一開始就放滿 ≈ $763
		Growth:     &Growth{PerHappy: 0.00005, PerUnhappy: 0.005, SlowMS: 500},
		Components: allComponents,
		random:     randomIncidents,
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
