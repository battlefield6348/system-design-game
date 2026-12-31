package sim

import (
	"errors"
	"maps"
	"slices"
)

// Checkpoint 是章節裡的存檔點：到了 AtSec 自動存檔，失敗時可以帶著當時的架構回到這裡重來
type Checkpoint struct {
	AtSec float64 `json:"at_sec"`
	Title string  `json:"title"` // 這一段情境的名稱
}

// snapshot 深拷貝會被就地修改的狀態；design、comps、out、order、inRPS、answers、defs、Code 只會整個換掉，可以共用
func (s *Sim) snapshot() *Sim {
	c := *s
	c.saved = nil
	c.backlog = maps.Clone(s.backlog)
	c.share = map[string]map[string]float64{}
	for k, v := range s.share {
		c.share[k] = maps.Clone(v)
	}
	c.inst = map[string][]*instance{}
	for k, list := range s.inst {
		for _, in := range list {
			cp := *in
			c.inst[k] = append(c.inst[k], &cp)
		}
	}
	c.traffic = slices.Clone(s.traffic)
	c.rules = slices.Clone(s.rules)
	c.redSince = maps.Clone(s.redSince)
	c.downUntil = maps.Clone(s.downUntil)
	c.faults = maps.Clone(s.faults)
	c.syncing = maps.Clone(s.syncing)
	c.ramps = slices.Clone(s.ramps)
	return &c
}

// Restore 回到最近的存檔點（時間、流量、花費、架構都回到那一刻）
func (s *Sim) Restore() error {
	if s.saved == nil {
		return errors.New("還沒有存檔點")
	}
	saved := s.saved
	*s = *saved.snapshot()
	s.saved = saved
	return nil
}
