package sim

import (
	"fmt"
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

// MustCompleteAt：某類請求必須在指定類型組件完成（例如寫入必須落地到資料庫）
func MustCompleteAt(id, text, profile string, t component.Type) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		ps := r.Profiles[profile]
		if ps == nil || ps.DoneRPS == 0 {
			return true, "尚無流量"
		}
		frac := ps.DoneAt[t] / ps.DoneRPS * 100
		return frac >= 99.9, fmt.Sprintf("%.0f%% 在 %s 完成", frac, t)
	}}
}

// --- 關卡 ---

var (
	readPost     = Profile{ID: "read_post", Name: "讀文章", Path: "/posts", Cacheable: true, Color: "#3b7dd8"}
	writeComment = Profile{ID: "write_comment", Name: "留言", Path: "/comments", Write: true, Color: "#d98a2b"}
)

// Levels 是所有關卡；每次呼叫回傳新副本（Rule 內含閉包，不可共用狀態）
func Levels() []*Level {
	return []*Level{level1(), levelComments()}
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

// level1：只有一台伺服器，流量由少到多，學會挑機器大小（垂直擴充）與它的天花板
func level1() *Level {
	return &Level{
		ID:          "blog",
		Title:       "第 1 關：個人部落格",
		DurationSec: 300,
		GraceSec:    15,
		StarCost:    [2]float64{50, 80}, // 跟著流量換規格、新聞後降回 ≈ $43 三星；升了不降 ≈ $64 二星；全程 XL $120 一星
		Growth:      &Growth{PerHappy: 0.002, PerUnhappy: 0.005, SlowMS: 500}, // 流失慢：超載不會因人跑光而自癒
		Components:  []component.Type{component.TrafficSource, component.WebServer},
		Events: []Event{
			{AtSec: 0, Message: "你的部落格上線了！現在只有朋友會來看。先挑一台機器：越大台撐越多人，但也越貴。", Pause: true,
				Traffic: []Traffic{{Profile: readPost, RPS: 2}},
				Add: []Rule{
					MaxDropRate("read_ok", "讀文章丟棄率 < 1%", readPost.ID, 1),
					MaxLatency("read_fast", "讀文章延遲 < 300ms", readPost.ID, 300),
				}},
			{AtSec: 60, Message: "朋友把文章分享到社群，讀者變多了。換規格要關機重開幾秒，挑好時機！", Pause: true,
				Traffic: []Traffic{{Profile: readPost, RPS: 8}}},
			{AtSec: 120, Message: "文章被大型論壇轉貼，流量又翻了好幾倍！", Pause: true,
				Traffic: []Traffic{{Profile: readPost, RPS: 40}}},
			{AtSec: 170, Message: "記者來信：10 秒後新聞會報導你的部落格，流量將暴增 3 倍！", Pause: true},
			{AtSec: 180, Message: "☄️ 上新聞了！流量 ×3 持續 30 秒！",
				Meteor: &Meteor{Multiplier: 3, DurationSec: 30}},
			{AtSec: 240, Message: "熱潮退了，讀者還在。用不到的大機器只是在燒錢。"},
			{AtSec: 290, Message: "XL 已經是最大台的機器了。人再多下去，一台怎麼換都撐不住……（下一關：負載平衡器）"},
		},
	}
}

// levelComments 是舊第 1 關（留言、資料庫、快取），之後拆成第 3、4 關
func levelComments() *Level {
	return &Level{
		ID:          "comments",
		Title:       "原型：讀者留言",
		DurationSec: 300,
		GraceSec:    15,
		StarCost:    [2]float64{50, 60}, // 隕石前才加開第 2 台 → 約 $50 三星；提早常駐 2 台 → $53+ 二星
		Growth:      &Growth{PerHappy: 0.002, PerUnhappy: 0.02, SlowMS: 500},
		Components:  []component.Type{component.TrafficSource, component.WebServer, component.Database, component.Cache, component.LoadBalancer},
		Events: []Event{
			{AtSec: 0, Message: "你的部落格上線了！讀者開始來看文章。", Pause: true,
				Traffic: []Traffic{{Profile: readPost, RPS: 5}},
				Add: []Rule{
					MaxDropRate("read_ok", "讀文章丟棄率 < 1%", readPost.ID, 1),
					MaxCost("budget", "成本 < $0.25/秒", 0.25),
				}},
			{AtSec: 60, Message: "新功能：讀者可以留言了。留言是寫入，不能遺失。", Pause: true,
				Traffic: []Traffic{{Profile: writeComment, RPS: 1}},
				Add: []Rule{
					MaxDropRate("write_ok", "留言不可遺失（丟棄率 < 0.1%）", writeComment.ID, 0.1),
					MustCompleteAt("write_db", "留言必須寫進資料庫", writeComment.ID, component.Database),
				}},
			{AtSec: 120, Message: "讀者變多了，大家開始抱怨網頁很慢。", Pause: true,
				Traffic: []Traffic{{Profile: readPost, RPS: 10}},
				Add:     []Rule{MaxLatency("read_fast", "讀文章延遲 < 300ms", readPost.ID, 300)}},
			{AtSec: 180, Message: "☄️ 隕石：你的文章上了熱門榜！流量 ×4 持續 30 秒！",
				Meteor: &Meteor{Multiplier: 4, DurationSec: 30}},
			{AtSec: 240, Message: "老闆加了預算，但要求網頁更快。", Pause: true,
				Remove: []string{"budget", "read_fast"},
				Add: []Rule{
					MaxCost("budget2", "成本 < $0.40/秒", 0.40),
					MaxLatency("read_faster", "讀文章延遲 < 150ms", readPost.ID, 150),
				}},
		},
	}
}
