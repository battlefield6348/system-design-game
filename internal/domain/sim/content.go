package sim

import (
	"fmt"
	"math"
	"slices"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
)

// 內容相關的行為：快取保存時間與舊內容、CDN、物件儲存。規格見 DESIGN_MODES.md。

// ttls 是快取的保存時間（Properties["ttl"]）：越長命中率越高，但內容更新後舊版留得越久
var ttls = map[string]struct{ sec, hit float64 }{
	"short": {5, 0.6},
	"mid":   {20, defaultHitRate},
	"long":  {60, 0.95},
}

const (
	cdnHitRate = 0.9
	// 每秒 1 次更新時，單篇熱門文章平均每秒被改到的次數
	editsPerArticle = 0.1
	// 更新經過快取時會清掉那一篇：每秒 1 次更新讓命中率少兩成，最多少三成
	purgeCost, maxPurgeCost = 0.2, 0.3
)

// hits 回傳節點 c 對請求 p 的命中率，以及命中之中屬於舊內容的比例。in 是本 tick 進到節點的各類流量
func (s *Sim) hits(c component.Component, p Profile, in map[string]*bucket) (rate, stale float64) {
	if p.Write {
		return 0, 0
	}
	f := s.faultOf(c.ID)
	switch {
	case c.Type == component.CDN && p.Static:
		if f.kind == FaultCDNDown {
			return 0, 0
		}
		return cdnHitRate, 0
	case c.Type != component.Cache || !p.Cacheable:
		return 0, 0
	}
	ttl, ok := ttls[fmt.Sprint(c.Properties["ttl"])]
	if !ok {
		ttl = ttls["mid"]
		ttl.hit = num(c.Properties, "hit_rate", ttl.hit)
	}
	// 同一路徑的寫入 = 更新內容；經過這台快取的會順便清掉舊版，沒經過的要等到期
	var purged, unseen float64
	for _, tr := range s.traffic {
		if tr.Profile.Write && tr.Profile.Path == p.Path {
			unseen += tr.RPS
			if b := in[tr.Profile.ID]; b != nil {
				purged += b.rps
			}
		}
	}
	unseen = math.Max(0, unseen-purged)
	rate = ttl.hit * (1 - math.Min(maxPurgeCost, purged*purgeCost))
	if f.kind == FaultCacheFlush { // 清空後在故障期間內線性回升
		rate *= math.Max(0, (s.t-f.from)/(f.till-f.from))
	}
	if x := unseen * editsPerArticle * ttl.sec; x > 0 { // 保存期間內平均有多少比例的時間是舊版
		stale = 1 - (1-math.Exp(-x))/x
	}
	return rate, stale
}

// storageOnly 依內容選路：靜態檔案有物件儲存可去就只去那裡，其他請求不會送進物件儲存
func (s *Sim) storageOnly(next []design.Connection, p Profile) []design.Connection {
	if !slices.ContainsFunc(next, func(e design.Connection) bool { return s.comps[e.ToID].Type == component.ObjectStorage }) {
		return next
	}
	var storage, rest []design.Connection
	for _, e := range next {
		if s.comps[e.ToID].Type == component.ObjectStorage {
			storage = append(storage, e)
		} else {
			rest = append(rest, e)
		}
	}
	if p.Static && len(storage) > 0 {
		return storage
	}
	return rest
}

// weight 是一個請求在伺服器與資料庫上抵幾個一般請求（圖片、影片較重）
func (s *Sim) weight(pid string) float64 {
	for _, tr := range s.traffic {
		if tr.Profile.ID == pid && tr.Profile.Weight > 0 {
			return tr.Profile.Weight
		}
	}
	return 1
}

// MaxStale：某類請求拿到舊內容的比例不得超過 pct%
func MaxStale(id, text, profile string, pct float64) Rule {
	return Rule{ID: id, Text: text, Check: func(r *TickResult) (bool, string) {
		ps := r.Profiles[profile]
		if ps == nil || ps.DoneRPS == 0 {
			return true, "尚無流量"
		}
		rate := ps.StaleRPS / ps.DoneRPS * 100
		return rate <= pct, fmt.Sprintf("舊內容 %.0f%%（上限 %.0f%%）", rate, pct)
	}}
}
