package sim

import (
	"system-design-game/internal/domain/component"
)

// FaultKind 是突發故障的種類
type FaultKind string

const (
	FaultCrash      FaultKind = "crash"        // 一台伺服器停止服務
	FaultSlowDB     FaultKind = "slow_db"      // 資料庫容量變小、延遲變長
	FaultCacheFlush FaultKind = "cache_flush"  // 快取命中率歸零，之後線性回升
	FaultCDNDown    FaultKind = "cdn_down"     // CDN 節點失效，檔案請求全部打回源站
	FaultDBCrash    FaultKind = "db_crash"     // 資料庫主機當機；有複本就在 FailoverSec 後接手
	FaultWorker     FaultKind = "worker_crash" // 一組 Worker 停止服務，工作留在佇列裡
	FaultIDGen      FaultKind = "id_gen_crash" // 發號器停止服務
	FaultExtSlow    FaultKind = "ext_slow"     // 外部服務變慢，部分工作做完了卻等不到回應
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
	FaultCDNDown:    component.CDN,
	FaultDBCrash:    component.Database,
	FaultWorker:     component.Worker,
	FaultIDGen:      component.IDGenerator,
	FaultExtSlow:    component.ExternalAPI,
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
