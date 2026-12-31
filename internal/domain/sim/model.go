// Package sim 是 v2 模擬引擎：以「請求類型」為最小單位，依架構圖逐 tick 計算流量、積壓、丟棄與成本，
// 並依關卡時間軸疊加規則。規格見 DESIGN_V2.md。
package sim

import (
	"math/rand"
	"system-design-game/internal/domain/component"
)

// Profile 是一種請求，帶語意讓組件能依內容決定行為
type Profile struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Path      string  `json:"path"`
	Write     bool    `json:"write"`
	Cacheable bool    `json:"cacheable"`
	Static    bool    `json:"static"`           // 圖片、影片等檔案：CDN 能就近回應，也能放物件儲存
	Weight    float64 `json:"weight,omitempty"` // 在伺服器與資料庫上抵幾個一般請求，0 = 1
	FarMS     float64 `json:"far_ms,omitempty"` // 海外請求多花的來回時間；在 CDN 完成就省掉
	Method    string  `json:"method"`           // RESTful 方法；前端依此決定請求球的顏色
	Hot       float64 `json:"hot,omitempty"`    // 集中在同一筆熱門資料的比例（0~1）：分片分不掉

	// 背景工作（見 jobs.go）
	Async       bool     `json:"async,omitempty"` // 這是背景工作，不是使用者送來的請求
	InMemory    bool     `json:"-"`               // 寫進快取就算完成（動態牆的粉絲清單存在快取裡）
	Job         *Profile `json:"job,omitempty"`   // 每個請求帶出的工作
	Fan         float64  `json:"fan,omitempty"`   // 每個請求帶出幾份
	SyncMS      float64  `json:"-"`               // 伺服器自己做工作時，請求要多等多久
	JobOptional bool     `json:"-"`               // 沒交出去就不做，改成讀取時現組（PullJob 指向它的讀取變重）
	PullJob     string   `json:"-"`
	PullWeight  float64  `json:"-"` // 沒有先推好（或 Ask 沒接上）時，資料庫做一次抵幾個一般請求

	// 先問再繼續（見 ask.go）
	Ask   *Profile         `json:"-"`               // 處理前要先問的事
	Query bool             `json:"query,omitempty"` // 這是系統內部的查詢，不是使用者送來的請求
	To    []component.Type `json:"-"`               // 只能送去這幾種元件
	Bot   bool             `json:"bot,omitempty"`   // 機器人：限流閘道會擋，也不算進滿意度
}

// Traffic 是某類請求的流量；事件中出現同 Profile.ID 時 RPS 會疊加
type Traffic struct {
	Profile Profile `json:"profile"`
	RPS     float64 `json:"rps"`
}

// Meteor 是突發的世界事件
type Meteor struct {
	Multiplier  float64 `json:"multiplier"`
	DurationSec float64 `json:"duration_sec"`
}

// Growth 是口碑效應：滿意的請求帶來更多流量，不滿意的趕走使用者
type Growth struct {
	PerHappy   float64 `json:"per_happy"`   // 每個滿意請求增加的 RPS
	PerUnhappy float64 `json:"per_unhappy"` // 每個不滿意請求（丟棄或太慢）減少的 RPS
	SlowMS     float64 `json:"slow_ms"`     // 平均延遲超過此值，完成的請求也算不滿意
}

// Rule 是一條需求；在被移除前每個 tick 都要通過
type Rule struct {
	ID    string                                       `json:"id"`
	Text  string                                       `json:"text"`
	Check func(r *TickResult) (ok bool, detail string) `json:"-"`
}

// Event 是關卡時間軸上的一個節點
type Event struct {
	AtSec   float64   `json:"at_sec"`
	Message string    `json:"message"`
	Add     []Rule    `json:"add,omitempty"`
	Remove  []string  `json:"remove,omitempty"`
	Traffic []Traffic `json:"traffic,omitempty"`
	Meteor  *Meteor   `json:"meteor,omitempty"`
	Fault   *Fault    `json:"fault,omitempty"`
	// Forecast 在事件前 LeadSec 秒（預設 ForecastSec）出現在預告欄並倒數，讓玩家有時間反應；遊戲不會自動暫停
	Forecast string  `json:"forecast,omitempty"`
	LeadSec  float64 `json:"lead_sec,omitempty"`
}

// Mode 決定關卡出現在首頁的哪一區；空白 = 不列在首頁
type Mode string

const (
	Campaign Mode = "campaign" // 關卡：一章教一種新元件
	Classic  Mode = "classic"  // 經典題：元件全開、事件隨機
)

// Level 是一個關卡
type Level struct {
	ID          string                   `json:"id"`
	Mode        Mode                     `json:"mode"`
	Title       string                   `json:"title"`
	Summary     string                   `json:"summary"` // 首頁卡片的介紹
	DurationSec float64                  `json:"duration_sec"`
	GraceSec    float64                  `json:"grace_sec"` // 規則紅燈可容忍秒數
	StarCost    float64                  `json:"star_cost"` // 三顆星各自獨立：過關、總花費 ≤ StarCost、整場滿意度 ≥ StarSat
	StarSat     float64                  `json:"star_sat"`
	Growth      *Growth                  `json:"growth,omitempty"`
	Components  []component.Type         `json:"components"` // 可用組件
	Events      []Event                  `json:"events"`
	Cluster     bool                     `json:"cluster,omitempty"`     // 開放資料庫與快取的複本、分片
	Checkpoints []Checkpoint             `json:"checkpoints,omitempty"` // 連續章節的存檔點
	random      func(*rand.Rand) []Event // 每場隨機排定的事件，由 Randomize 展開
}

// EdgeFlow 是一條線上某類請求的流量（前端依此生成圓點）
type EdgeFlow struct {
	From    string  `json:"from"`
	To      string  `json:"to"`
	Profile string  `json:"profile"`
	RPS     float64 `json:"rps"`
}

// NodeStat 是一個節點本 tick 的狀態
type NodeStat struct {
	ID        string         `json:"id"`
	Type      component.Type `json:"type"`
	InRPS     float64        `json:"in_rps"`
	Capacity  float64        `json:"capacity"`
	Backlog   float64        `json:"backlog"`
	MaxQueue  float64        `json:"max_queue"`
	DropRPS   float64        `json:"drop_rps"`
	LatencyMS float64        `json:"latency_ms"`
	Instances []InstanceStat `json:"instances,omitempty"` // 僅伺服器：每台跑的版本與部署狀態
	DownLeft  float64        `json:"down_left,omitempty"` // 整個節點開機或換規格的剩餘停機秒數（伺服器換規格看 Instances）
	Fault     FaultKind      `json:"fault,omitempty"`     // 正在發生的故障
	FaultLeft float64        `json:"fault_left,omitempty"`
}

// ProfileStat 是某類請求本 tick 的端到端統計
type ProfileStat struct {
	OfferedRPS   float64                    `json:"offered_rps"`
	DoneRPS      float64                    `json:"done_rps"`
	DropRPS      float64                    `json:"drop_rps"`
	StaleRPS     float64                    `json:"stale_rps"`         // 完成的請求中拿到舊內容的
	DupRPS       float64                    `json:"dup_rps,omitempty"` // 重複做的背景工作（重複寄信、重複扣款）
	WaitMS       float64                    `json:"wait_ms,omitempty"` // 背景工作在佇列裡還要等多久
	AvgLatencyMS float64                    `json:"avg_latency_ms"`
	MaxLatencyMS float64                    `json:"max_latency_ms"`
	DoneAt       map[component.Type]float64 `json:"done_at"` // 在哪類組件完成（拓撲規則用）
	latSum       float64
}

// RuleStatus 是規則燈號
type RuleStatus struct {
	ID        string  `json:"id"`
	Text      string  `json:"text"`
	OK        bool    `json:"ok"`
	Detail    string  `json:"detail"`
	GraceLeft float64 `json:"grace_left"` // 紅燈時剩餘寬限秒數
}

// TickResult 是一個 tick 的完整輸出
type TickResult struct {
	T          float64                 `json:"t"`
	Profiles   map[string]*ProfileStat `json:"profiles"`
	ProfileDef []Profile               `json:"profile_def"`
	Nodes      []NodeStat              `json:"nodes"`
	Edges      []EdgeFlow              `json:"edges"`
	CostPerSec float64                 `json:"cost_per_sec"`
	Spent      float64                 `json:"spent"`
	Code       Code                    `json:"code"` // 最新買到的程式碼版本（尚未部署的也算）
	Meteor     bool                    `json:"meteor"`
	// Satisfaction = 滿意請求 / 送出請求（0~1）；GrowthRPS = 本秒口碑造成的流量變化
	Satisfaction float64      `json:"satisfaction"`
	GrowthRPS    float64      `json:"growth_rps"`
	Rules        []RuleStatus `json:"rules"`
	Fired        []Event      `json:"fired"`                // 本 tick 觸發的事件
	Checkpoint   string       `json:"checkpoint,omitempty"` // 本 tick 存檔的情境名稱
	Upcoming     []Upcoming   `json:"upcoming"`             // 進入預告時間的事件
	Status       string       `json:"status"`               // running | failed | won
	FailReason   string       `json:"fail_reason,omitempty"`
	Stars        int          `json:"stars,omitempty"`
	OverallSat   float64      `json:"overall_sat"` // 整場累計滿意度（0~1）
}

// Upcoming 是預告欄的一筆：再過 InSec 秒會發生 Forecast 描述的事
type Upcoming struct {
	Forecast string  `json:"forecast"`
	InSec    float64 `json:"in_sec"`
}
