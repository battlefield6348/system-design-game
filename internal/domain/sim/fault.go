package sim

import (
	"math"
	"system-design-game/internal/domain/component"
)

// FaultKind 是突發故障的種類
type FaultKind string

const (
	FaultCrash      FaultKind = "crash"       // 一台伺服器停止服務
	FaultSlowDB     FaultKind = "slow_db"     // 資料庫容量變小、延遲變長
	FaultCacheFlush FaultKind = "cache_flush" // 快取命中率歸零，之後線性回升
)

// 資料庫變慢時的容量與延遲倍率
const (
	slowDBCapacity = 0.3
	slowDBLatency  = 3.0
)

// Fault 是事件帶來的故障；架構裡沒有對應元件就不產生效果
type Fault struct {
	Kind        FaultKind `json:"kind"`
	DurationSec float64   `json:"duration_sec"`
	Pick        int       `json:"-"` // 有多個目標時：0 = 流量最大的，n = 依擺放順序循環數到第 n 個
}

var faultTarget = map[FaultKind]component.Type{
	FaultCrash:      component.WebServer,
	FaultSlowDB:     component.Database,
	FaultCacheFlush: component.Cache,
}

// activeFault 是某個節點身上正在發生的故障
type activeFault struct {
	kind       FaultKind
	from, till float64
}

// startFault 從有流量的對應元件中挑一個，讓它故障
func (s *Sim) startFault(f Fault) {
	var targets []string
	busiest := 0
	for _, id := range s.order {
		if s.comps[id].Type != faultTarget[f.Kind] || s.inRPS[id] <= 0 {
			continue
		}
		targets = append(targets, id)
		if s.inRPS[id] > s.inRPS[targets[busiest]] {
			busiest = len(targets) - 1
		}
	}
	if len(targets) == 0 {
		return
	}
	i := busiest
	if f.Pick > 0 {
		i = (f.Pick - 1) % len(targets)
	}
	s.faults[targets[i]] = activeFault{f.Kind, s.t, s.t + f.DurationSec}
}

// faultOf 回傳節點身上還沒結束的故障；沒有就是零值
func (s *Sim) faultOf(id string) activeFault {
	if f := s.faults[id]; s.t < f.till {
		return f
	}
	return activeFault{}
}

// hitRate 是快取目前的命中率；清空後在故障期間內線性回升
func (s *Sim) hitRate(c component.Component) float64 {
	rate := num(c.Properties, "hit_rate", defaultHitRate)
	if f := s.faultOf(c.ID); f.kind == FaultCacheFlush {
		rate *= math.Max(0, (s.t-f.from)/(f.till-f.from))
	}
	return rate
}
