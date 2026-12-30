package sim

import (
	"fmt"
	"math"
	"system-design-game/internal/domain/component"
)

// 資料庫與快取的多台部署。規格見 DESIGN_MODES.md。
//   複本（Properties["replicas"]）：每片多幾份拷貝，分擔讀取、主機掛了能接手；寫入每份都要做，且同步有延遲。
//   分片（Properties["shards"]）：資料拆到幾片，讀寫都分散；但熱門資料全落在同一片。

const (
	maxReplicas, maxShards = 5, 8
	FailoverSec            = 5.0 // 主機掛掉後，複本接手要多久
	// 複本落後：平常 2% 的複本讀取拿到舊資料；使用率超過 70% 後快速惡化，滿載時一半是舊的
	baseLagStale, maxLagStale, lagFrom = 0.02, 0.5, 0.7
)

func clustered(t component.Type) bool { return t == component.Database || t == component.Cache }

// copies 回傳分片數與每片的複本數；新加的複本要先同步完才算數
func (s *Sim) copies(c component.Component) (shards, replicas float64) {
	shards, replicas = owned(c)
	if g := s.syncing[c.ID]; s.t < g.till {
		replicas = math.Min(replicas, g.replicas)
	}
	return shards, replicas
}

// owned 是付錢的份數（同步中的也要付）
func owned(c component.Component) (shards, replicas float64) {
	if !clustered(c.Type) {
		return 1, 0
	}
	shards = math.Min(maxShards, math.Max(1, num(c.Properties, "shards", 1)))
	replicas = math.Min(maxReplicas, math.Max(0, num(c.Properties, "replicas", 0)))
	return shards, replicas
}

// syncing 是正在同步的複本：till 之前仍只有原本的 replicas 份能用
type syncing struct{ replicas, till float64 }

// loadPerRequest：平均一個請求讓「最忙的那台」多做多少工作；節點容量 = 單台容量 / 這個值
func (s *Sim) loadPerRequest(c component.Component, share map[string]float64, shards, replicas float64) float64 {
	var load float64
	for pid, f := range share {
		p := s.defs[pid]
		w := f * (p.Hot + (1-p.Hot)/shards) // 熱門的部分全在同一片，其餘平均分散
		if !p.Write {
			w /= 1 + replicas
		}
		if c.Type == component.Database {
			w *= s.weight(pid) * math.Max(1, p.PullWeight)
		}
		load += w
	}
	if load == 0 {
		return 1 / shards
	}
	return load
}

// lagStale：從複本讀到舊資料的比例；load 是使用率
func lagStale(replicas, load float64) float64 {
	behind := baseLagStale + (maxLagStale-baseLagStale)*math.Min(1, math.Max(0, (load-lagFrom)/(1-lagFrom)))
	return replicas / (1 + replicas) * behind
}

// JobWithin：背景工作從產生到做完不得超過 sec 秒；沒人處理也算超時
func JobWithin(id, text, job string, sec float64) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		ps := r.Profiles[job]
		if ps == nil || ps.OfferedRPS == 0 && ps.WaitMS == 0 {
			return true, "尚無工作"
		}
		wait := math.Max(ps.WaitMS, ps.AvgLatencyMS) / 1000
		if wait >= maxWaitMS/1000 {
			return false, "沒有 Worker 在處理"
		}
		return wait <= sec, fmt.Sprintf("要等 %.1f 秒（上限 %.0f 秒）", wait, sec)
	}}
}
