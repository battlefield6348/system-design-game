package sim

import (
	"fmt"
	"math"
	"slices"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
)

// 先問再繼續：伺服器或 Worker 處理請求前，先向另一個元件要答案（領短碼、扣庫存、查這封寄過沒）。
// 查詢本身也是一種流量（Profile.Ask），會占用被問的元件；問不到答案，請求就失敗。規格見 DESIGN_MODES.md。

const (
	botBlocked = 0.9 // 限流閘道擋下多少機器人
	// 外部服務變慢時：處理量、延遲倍率，以及「其實做完了，但等不到回應」的比例
	extSlowCapacity, extSlowLatency, extTimeout = 0.5, 10.0, 0.3
)

// answer 是上個 tick 問到的結果。查詢的目標排在發問者後面才計算，所以晚一個 tick 用
type answer struct{ fail, latMS float64 }

// asks 回傳節點處理 p 時要去哪裡問；空的 = 不用問，或沒接上可以問的元件
func (s *Sim) asks(node string, p Profile) []design.Connection {
	if p.Ask == nil || s.comps[node].Type != asker(p) {
		return nil
	}
	return s.route(node, *p.Ask)
}

func asker(p Profile) component.Type {
	if p.Async {
		return component.Worker
	}
	return component.WebServer
}

// shareOf 是某類元件中符合條件的比例
func (s *Sim) shareOf(t component.Type, ok func(id string) bool) float64 {
	var all, on float64
	for id, c := range s.comps {
		if c.Type == t {
			all++
			if ok(id) {
				on++
			}
		}
	}
	if all == 0 {
		return 0
	}
	return on / all
}

func (s *Sim) askShare(p Profile) float64 {
	return s.shareOf(asker(p), func(id string) bool { return len(s.asks(id, p)) > 0 })
}

// ask 回傳平均每個請求要問幾次，以及問不到的比例和多等的時間；rps 是這個節點的請求量
func (s *Sim) ask(p Profile, to string, rps float64) (times, fail, latMS float64) {
	batch := 1.0
	if c := s.comps[to]; c.Type == component.IDGenerator {
		batch = math.Max(1, num(c.Properties, "batch", 1))
	}
	a := s.answers[p.Ask.ID]
	// shortcut: 假設發號器當機那一刻，每台伺服器手上都有一整批號碼；要模擬剩餘號碼時再逐台記錄。
	if f := s.faultOf(to); batch > 1 && f.kind == FaultIDGen && (s.t-f.from)*rps < batch {
		a.fail = 0
	}
	return 1 / batch, a.fail, a.latMS / batch
}

// remember 記下這個 tick 各種查詢的結果，給下個 tick 用
func (s *Sim) remember(res *TickResult) {
	s.answers = map[string]answer{}
	for pid, p := range s.defs {
		if ps := res.Profiles[pid]; p.Query && ps.OfferedRPS > 0 {
			s.answers[pid] = answer{1 - math.Min(1, ps.DoneRPS/ps.OfferedRPS), ps.AvgLatencyMS}
		}
	}
}

// stockLost：快取剛清空，記在裡面的庫存或紀錄暫時不能用；有複本就由複本接手
func (s *Sim) stockLost(c component.Component) bool {
	f := s.faultOf(c.ID)
	_, replicas := s.copies(c)
	return f.kind == FaultCacheFlush && (replicas == 0 || s.t-f.from <= FailoverSec)
}

// only 判斷元件 t 能不能收請求 p：有指定去處的只去那裡；發號器和外部服務只收指定要去的
func only(p Profile, t component.Type) bool {
	if len(p.To) > 0 || t == component.IDGenerator || t == component.ExternalAPI {
		return slices.Contains(p.To, t)
	}
	return true
}

// MaxDuplicate：某類工作重複做的比例不得超過 pct%
func MaxDuplicate(id, text, job string, pct float64) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		ps := r.Profiles[job]
		if ps == nil || ps.DoneRPS+ps.DupRPS == 0 {
			return true, "尚無工作"
		}
		rate := ps.DupRPS / (ps.DoneRPS + ps.DupRPS) * 100
		return rate <= pct, fmt.Sprintf("重複 %.0f%%（上限 %.0f%%）", rate, pct)
	}}
}
