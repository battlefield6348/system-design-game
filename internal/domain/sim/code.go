package sim

import (
	"fmt"
	"maps"
	"system-design-game/internal/domain/component"
)

// Tier 是程式碼效率等級（＝請了多高級的工程師）
type Tier string

const (
	Low  Tier = "low"
	Mid  Tier = "mid"
	High Tier = "high"
)

// 低 = 預設程式碼，倍率以它為基準，維持既有關卡平衡；數值待調
type tierSpec struct{ speed, lat, price float64 }

var tiers = map[Tier]tierSpec{
	Low:  {1, 1, 0},
	Mid:  {1.5, 0.8, 4},
	High: {2.5, 0.5, 10},
}

// DeploySec 是部署一台伺服器的時間；期間該台不接流量，遊戲時間照走
const DeploySec = 5.0

// Code 是一個程式碼版本：請求類型 → 效率等級；沒列到的請求類型 = Low
type Code map[string]Tier

func (c Code) tier(pid string) tierSpec {
	if t, ok := tiers[c[pid]]; ok {
		return t
	}
	return tiers[Low]
}

// instance 是伺服器節點裡的一台機器，跑部署到它身上的版本
type instance struct {
	code        Code
	pending     Code // 部署中的版本，deployUntil 到了才生效
	deployUntil float64
}

// InstanceStat 是一台機器的狀態（前端顯示版本與部署倒數）
type InstanceStat struct {
	Code       Code    `json:"code"`
	DeployLeft float64 `json:"deploy_left"` // > 0 = 部署中，不接流量
}

// BuyCode 花錢把某類請求的程式碼升級到指定等級，產生新的最新版本；要部署到伺服器才會生效。
// 只付等級價差，費用一次性計入總花費。
func (s *Sim) BuyCode(profile string, t Tier) error {
	next, ok := tiers[t]
	if !ok {
		return fmt.Errorf("沒有 %s 這個等級", t)
	}
	if !s.hasProfile(profile) {
		return fmt.Errorf("沒有 %s 這種請求", profile)
	}
	cur := s.latest.tier(profile)
	if next.price <= cur.price {
		return fmt.Errorf("已經有同等或更好的程式碼")
	}
	s.spent += next.price - cur.price
	s.latest = maps.Clone(s.latest) // 新版本；已部署的機器保留舊版本
	if s.latest == nil {
		s.latest = Code{}
	}
	s.latest[profile] = t
	return nil
}

// Deploy 把最新版本部署到伺服器節點的指定機器（索引從 0 開始）
func (s *Sim) Deploy(node string, idx []int) error {
	c, ok := s.comps[node]
	if !ok || c.Type != component.WebServer {
		return fmt.Errorf("只能部署到伺服器")
	}
	_, n := specOf(c)
	insts := s.instances(node, int(n))
	for _, i := range idx {
		if i < 0 || i >= len(insts) {
			return fmt.Errorf("沒有第 %d 台伺服器", i+1)
		}
	}
	for _, i := range idx {
		insts[i].pending, insts[i].deployUntil = s.latest, s.t+DeploySec
	}
	return nil
}

func (s *Sim) hasProfile(pid string) bool {
	for _, tr := range s.traffic {
		if tr.Profile.ID == pid {
			return true
		}
	}
	return false
}

// instances 回傳節點的機器清單並對齊台數：新增的機器跑預設程式碼，減少時從最後一台移除
func (s *Sim) instances(node string, n int) []*instance {
	insts := s.inst[node]
	for len(insts) < n {
		insts = append(insts, &instance{})
	}
	insts = insts[:n]
	s.inst[node] = insts
	return insts
}

// serverCapacity 算伺服器節點的總容量與各請求類型的基礎延遲。
// 每台容量 = maxQPS / Σ(占比 × 該類重量 / 該類速度倍率)；部署中的機器容量 0。
// shortcut: 假設負載平衡依各台容量分流（不是平均分），之後要模擬慢機器拖累整體時再改。
func (s *Sim) serverCapacity(node string, sp spec, n int, share map[string]float64) (capacity float64, baseLat map[string]float64, stats []InstanceStat) {
	baseLat = map[string]float64{}
	latW := map[string]float64{}
	for _, in := range s.instances(node, n) {
		if in.pending != nil && s.t >= in.deployUntil {
			in.code, in.pending = in.pending, nil
		}
		st := InstanceStat{Code: in.code}
		if in.pending != nil {
			st.DeployLeft = in.deployUntil - s.t
			stats = append(stats, st)
			continue
		}
		stats = append(stats, st)
		var work float64 // 每個請求平均要花幾個「基準請求」的時間
		for pid, f := range share {
			w, _ := s.serverWork(node, pid)
			work += f * w / in.code.tier(pid).speed
		}
		c := sp.maxQPS
		if work > 0 {
			c = sp.maxQPS / work
		}
		capacity += c
		for pid := range share {
			latW[pid] += c * in.code.tier(pid).lat
		}
	}
	for pid := range share {
		baseLat[pid] = sp.baseLat
		if capacity > 0 {
			baseLat[pid] = sp.baseLat * latW[pid] / capacity
		}
		_, wait := s.serverWork(node, pid)
		baseLat[pid] += wait
	}
	return capacity, baseLat, stats
}
