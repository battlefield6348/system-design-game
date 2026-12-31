package sim

import (
	"fmt"
	"strings"
	"system-design-game/internal/domain/component"
)

// --- 規則建構函式 ---

// MaxDropRate：某類請求的丟棄率不得超過 pct%
func MaxDropRate(id, text, profile string, pct float64) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		ps := r.Profiles[profile]
		if ps == nil || ps.OfferedRPS == 0 {
			return true, "尚無流量"
		}
		rate := ps.DropRPS / ps.OfferedRPS * 100
		return rate <= pct, fmt.Sprintf("丟棄率 %.1f%%（上限 %.1f%%）", rate, pct)
	}}
}

// MaxLatency：某類請求的平均延遲不得超過 ms
func MaxLatency(id, text, profile string, ms float64) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		ps := r.Profiles[profile]
		if ps == nil || ps.DoneRPS == 0 {
			return true, "尚無流量"
		}
		return ps.AvgLatencyMS <= ms, fmt.Sprintf("平均延遲 %.0fms（上限 %.0fms）", ps.AvgLatencyMS, ms)
	}}
}

// MaxCost：每秒成本不得超過 perSec
func MaxCost(id, text string, perSec float64) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		return r.CostPerSec <= perSec, fmt.Sprintf("成本 $%.2f/秒（上限 $%.2f）", r.CostPerSec, perSec)
	}}
}

// MustCompleteAt：某類請求必須在指定類型（任一種）組件完成（例如寫入必須落地到資料庫）
func MustCompleteAt(id, text, profile string, types ...component.Type) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		ps := r.Profiles[profile]
		if ps == nil || ps.DoneRPS == 0 {
			return true, "尚無流量"
		}
		var done float64
		var names []string
		for _, t := range types {
			done += ps.DoneAt[t]
			names = append(names, string(t))
		}
		frac := done / ps.DoneRPS * 100
		return frac >= 99.9, fmt.Sprintf("%.0f%% 在 %s 完成", frac, strings.Join(names, " 或 "))
	}}
}

// --- 關卡 ---

var (
	readPost     = Profile{ID: "read_post", Name: "讀文章", Path: "/posts", Cacheable: true, Method: "GET"}
	writeComment = Profile{ID: "write_comment", Name: "留言", Path: "/comments", Write: true, Method: "POST"}
)

// Levels 是所有關卡；每次呼叫回傳新副本（Rule 內含閉包，不可共用狀態）
func Levels() []*Level {
	return []*Level{chapter1(), chapter2(), chapter3(), tinyURL(), video(), youTube(), newsFeed(), notifications(), flashSale(), levelComments()}
}

// LevelByID 依 ID 取得關卡
func LevelByID(id string) (*Level, error) {
	for _, l := range Levels() {
		if l.ID == id {
			return l, nil
		}
	}
	return nil, fmt.Errorf("找不到關卡 %s", id)
}

// levelComments 是舊第 1 關（留言、資料庫、快取），之後拆成第 3、4 關
func levelComments() *Level {
	return &Level{
		ID:          "comments",
		Title:       "原型：讀者留言",
		DurationSec: 300,
		GraceSec:    15,
		StarCost:    50, // 隕石前才加開第 2 台 → 約 $50 三星；提早常駐 2 台 → $53+ 二星
		StarSat:     0.95,
		Growth:      &Growth{PerHappy: 0.002, PerUnhappy: 0.02, SlowMS: 500},
		Components:  []component.Type{component.TrafficSource, component.WebServer, component.Database, component.Cache, component.LoadBalancer},
		Events: []Event{
			{AtSec: 0, Message: "你的部落格上線了！讀者開始來看文章。",
				Traffic: []Traffic{{Profile: readPost, RPS: 5}},
				Add: []Rule{
					MaxDropRate("read_ok", "讀文章丟棄率 < 1%", readPost.ID, 1),
					MaxCost("budget", "成本 < $0.25/秒", 0.25),
				}},
			{AtSec: 60, Message: "新功能：讀者可以留言了。留言是寫入，不能遺失。", Forecast: "留言功能即將上線：留言是寫入，必須存進資料庫、不能遺失。",
				Traffic: []Traffic{{Profile: writeComment, RPS: 1}},
				Add: []Rule{
					MaxDropRate("write_ok", "留言不可遺失（丟棄率 < 0.1%）", writeComment.ID, 0.1),
					MustCompleteAt("write_db", "留言必須寫進資料庫", writeComment.ID, component.Database),
				}},
			{AtSec: 120, Message: "讀者變多了，大家開始抱怨網頁很慢。", Forecast: "讀者持續增加，網頁速度會被要求在 300ms 內。",
				Traffic: []Traffic{{Profile: readPost, RPS: 10}},
				Add:     []Rule{MaxLatency("read_fast", "讀文章延遲 < 300ms", readPost.ID, 300)}},
			{AtSec: 180, Message: "☄️ 隕石：你的文章上了熱門榜！流量 ×4 持續 30 秒！", Forecast: "你的文章快擠進熱門榜了，流量可能暴增 4 倍、持續 30 秒。",
				Meteor: &Meteor{Multiplier: 4, DurationSec: 30}},
			{AtSec: 240, Message: "老闆加了預算，但要求網頁更快。", Forecast: "老闆說會加預算（成本 < $0.40/秒），但讀文章延遲要壓到 150ms 內。",
				Remove: []string{"budget", "read_fast"},
				Add: []Rule{
					MaxCost("budget2", "成本 < $0.40/秒", 0.40),
					MaxLatency("read_faster", "讀文章延遲 < 150ms", readPost.ID, 150),
				}},
		},
	}
}
