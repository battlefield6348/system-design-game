package sim

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
)

// spec 是組件的預設效能；Component.Properties 可覆寫（max_qps、base_latency、max_queue、instances、hit_rate、ttl）
type spec struct{ maxQPS, baseLat, maxQueue, cost float64 }

var defaults = map[component.Type]spec{
	component.WebServer:     {40, 30, 80, 0.05},
	component.Database:      {25, 20, 30, 0.08},
	component.Cache:         {1000, 2, 2000, 0.03},
	component.LoadBalancer:  {1000, 1, 2000, 0.02},
	component.CDN:           {2000, 10, 4000, 0.12},
	component.MessageQueue:  {0, 5, 50000, 0.03}, // 能送出多少由後面的 Worker 決定
	component.Worker:        {40, 30, 80, 0.05},
	component.ObjectStorage: {400, 40, 800, 0.03},
	component.APIGateway:    {2000, 2, 4000, 0.03},
	component.IDGenerator:   {1000, 2, 100, 0.02},
	component.ExternalAPI:   {500, 120, 100, 0.05},
}

var genericSpec = spec{50, 50, 100, 0.05}

// sizes 是伺服器機器大小（Properties["size"]）：容量與成本倍率；越大越不划算，且有上限（垂直擴充的天花板）
var sizes = map[string]struct{ qps, cost float64 }{
	"S":  {0.25, 0.4},
	"M":  {1, 1},
	"L":  {2.5, 3},
	"XL": {5, 8},
}

// ResizeSec 是伺服器換規格的停機時間
const ResizeSec = 8.0

// BootSec 是開場後新增的伺服器、資料庫要多久才能服務；避免用「刪掉重放」繞過停機與當機
const BootSec = 8.0

// sizedQPS：可選大小的組件在 M 規格時的容量（資料庫選了大小就不再用預設容量）
var sizedQPS = map[component.Type]float64{component.WebServer: 40, component.Database: 60, component.Worker: 40}

// RampSec：開場後事件帶來的流量在這段時間內線性長上去，不會一瞬間灌進來
const RampSec = 20.0

// ForecastSec：事件預設提前多久出現在預告欄
const ForecastSec = 20.0

// ramp 是正在爬升中的流量
type ramp struct {
	profile    string
	perSec     float64
	from, till float64
}

const defaultHitRate = 0.8

// Sim 是一場進行中的關卡
type Sim struct {
	level   *Level
	design  *design.Design
	order   []string // 拓撲排序後的組件 ID
	comps   map[string]component.Component
	out     map[string][]design.Connection
	backlog map[string]float64
	share   map[string]map[string]float64 // 節點上次各請求類型占比（無新流量時用來分配積壓）
	inst    map[string][]*instance        // 伺服器節點的每台機器（跑哪個版本、是否部署中）
	latest  Code                          // 最新買到的程式碼版本

	t           float64
	fired       int
	traffic     []Traffic
	rules       []Rule
	redSince    map[string]float64
	downUntil   map[string]float64 // 整個節點的停機結束時間（資料庫換規格、伺服器與資料庫開機）
	faults      map[string]activeFault
	syncing     map[string]syncing // 正在同步的複本
	defs        map[string]Profile // 本 tick 出現的請求與工作定義
	answers     map[string]answer  // 上個 tick 各種內部查詢的結果（見 ask.go）
	inRPS       map[string]float64 // 上個 tick 各節點的流量（挑故障目標用）
	ramps       []ramp
	happySum    float64 // 整場累計：滿意請求數、送出請求數（第三顆星用）
	offeredSum  float64
	meteorUntil float64
	meteorMul   float64
	spent       float64
	status      string
	failReason  string
	cp          int  // 下一個存檔點
	saved       *Sim // 最近一次存檔
}

// New 建立一場關卡
func New(level *Level, d *design.Design) (*Sim, error) {
	s := &Sim{level: level, backlog: map[string]float64{}, share: map[string]map[string]float64{}, inst: map[string][]*instance{}, redSince: map[string]float64{}, downUntil: map[string]float64{}, faults: map[string]activeFault{}, syncing: map[string]syncing{}, status: "running"}
	return s, s.SetDesign(d)
}

// SetDesign 換上新的架構（玩家修改後），保留同 ID 節點的積壓
func (s *Sim) SetDesign(d *design.Design) error {
	comps := map[string]component.Component{}
	indeg := map[string]int{}
	for _, c := range d.Components {
		comps[c.ID] = c
		indeg[c.ID] = 0
	}
	out := map[string][]design.Connection{}
	for _, c := range d.Connections {
		if _, ok := comps[c.FromID]; !ok {
			continue
		}
		if _, ok := comps[c.ToID]; !ok {
			continue
		}
		out[c.FromID] = append(out[c.FromID], c)
		indeg[c.ToID]++
	}
	// Kahn 拓撲排序；依 d.Components 順序保持結果穩定
	var order []string
	for len(order) < len(comps) {
		progressed := false
		for _, c := range d.Components {
			if indeg[c.ID] == 0 {
				indeg[c.ID] = -1
				order = append(order, c.ID)
				for _, e := range out[c.ID] {
					indeg[e.ToID]--
				}
				progressed = true
			}
		}
		if !progressed {
			return fmt.Errorf("架構中有循環連線")
		}
	}
	for id, c := range comps {
		old, ok := s.comps[id]
		if !ok && s.t > 0 && (c.Type == component.WebServer || c.Type == component.Database || c.Type == component.Worker) {
			s.downUntil[id] = s.t + BootSec
		}
		if ok && s.t > 0 && c.Type != component.WebServer && old.Properties["size"] != c.Properties["size"] {
			s.downUntil[id] = s.t + ResizeSec // 資料庫換規格同樣要停機
		}
		if ok && s.t > 0 && clustered(c.Type) {
			if num(old.Properties, "shards", 1) != num(c.Properties, "shards", 1) {
				s.downUntil[id] = s.t + ResizeSec // 重新分片要搬資料
			}
			if have, want := num(old.Properties, "replicas", 0), num(c.Properties, "replicas", 0); want > have {
				if g := s.syncing[id]; s.t < g.till {
					have = math.Min(have, g.replicas)
				}
				s.syncing[id] = syncing{have, s.t + BootSec}
			}
		}
		if ok && s.t > 0 && c.Type == component.WebServer && old.Properties["size"] != c.Properties["size"] {
			_, n := specOf(c)
			for _, in := range s.instances(id, int(n)) { // 換規格要關機重開；上線前調整不算
				if in.pending == nil {
					in.pending = in.code
					if in.pending == nil {
						in.pending = Code{}
					}
				}
				in.deployUntil = s.t + ResizeSec
			}
		}
	}
	for id := range s.inst {
		if comps[id].Type != component.WebServer {
			delete(s.inst, id) // 伺服器被移除，機器與版本一起消失
		}
	}
	s.design, s.comps, s.out, s.order = d, comps, out, order
	return nil
}

func num(m component.Metadata, key string, def float64) float64 {
	switch v := m[key].(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case int64:
		return float64(v)
	}
	return def
}

func specOf(c component.Component) (sp spec, instances float64) {
	sp, ok := defaults[c.Type]
	if !ok {
		sp = genericSpec
	}
	sp.maxQPS = num(c.Properties, "max_qps", sp.maxQPS)
	sp.baseLat = num(c.Properties, "base_latency", sp.baseLat)
	sp.maxQueue = num(c.Properties, "max_queue", sp.maxQueue)
	if c.OperationalCost > 0 {
		sp.cost = c.OperationalCost
	}
	if sz, ok := sizes[fmt.Sprint(c.Properties["size"])]; ok {
		if q, ok := sizedQPS[c.Type]; ok {
			sp.maxQPS, sp.cost = q*sz.qps, sp.cost*sz.cost
		}
	}
	return sp, math.Max(1, num(c.Properties, "instances", 1))
}

// matches 判斷連線是否接受此請求：all / read / write / 路徑前綴
func matches(trafficType string, p Profile) bool {
	switch {
	case trafficType == "" || trafficType == "all":
		return true
	case trafficType == "read":
		return !p.Write
	case trafficType == "write":
		return p.Write
	case strings.HasPrefix(trafficType, "/"):
		return strings.HasPrefix(p.Path, trafficType)
	}
	return false
}

type bucket struct{ rps, latSum float64 } // latSum = Σ rps×延遲，用來算加權平均

// Tick 推進 dt 秒並回傳結果；關卡結束後時間不再前進
func (s *Sim) Tick(dt float64) *TickResult {
	res := &TickResult{Profiles: map[string]*ProfileStat{}, Edges: make([]EdgeFlow, 0, len(s.design.Connections)*len(s.traffic)), Nodes: make([]NodeStat, 0, len(s.order))} // Edges 不留 nil：前端拿到 [] 而不是 null
	if s.status == "running" {
		s.t += dt
	} else {
		dt = 0
	}
	res.T = s.t

	// 1. 觸發到時的事件
	for s.fired < len(s.level.Events) && s.level.Events[s.fired].AtSec <= s.t {
		ev := s.level.Events[s.fired]
		s.fired++
		s.apply(ev)
		res.Fired = append(res.Fired, ev)
	}
	for s.cp < len(s.level.Checkpoints) && s.level.Checkpoints[s.cp].AtSec <= s.t {
		res.Checkpoint = s.level.Checkpoints[s.cp].Title
		s.cp++
		s.saved = s.snapshot()
	}
	for _, r := range s.ramps {
		if step := math.Min(s.t, r.till) - math.Max(s.t-dt, r.from); step > 0 {
			for i := range s.traffic {
				if s.traffic[i].Profile.ID == r.profile {
					s.traffic[i].RPS = math.Max(0, s.traffic[i].RPS+r.perSec*step)
				}
			}
		}
	}
	res.Upcoming = []Upcoming{}
	for _, ev := range s.level.Events[s.fired:] {
		lead := ev.LeadSec
		if lead == 0 {
			lead = ForecastSec
		}
		if ev.Forecast != "" && ev.AtSec-s.t <= lead {
			res.Upcoming = append(res.Upcoming, Upcoming{ev.Forecast, ev.AtSec - s.t})
		}
	}

	mul := 1.0
	if s.t < s.meteorUntil {
		mul, res.Meteor = s.meteorMul, true
	}
	profiles := map[string]Profile{}
	for _, tr := range s.traffic {
		profiles[tr.Profile.ID] = tr.Profile
		res.ProfileDef = append(res.ProfileDef, tr.Profile)
		res.Profiles[tr.Profile.ID] = &ProfileStat{OfferedRPS: tr.RPS * mul, DoneAt: map[component.Type]float64{}}
	}
	for _, tr := range s.traffic {
		if j := tr.Profile.Job; j != nil && res.Profiles[j.ID] == nil {
			profiles[j.ID] = *j
			res.ProfileDef = append(res.ProfileDef, *j)
			res.Profiles[j.ID] = &ProfileStat{DoneAt: map[component.Type]float64{}}
		}
	}
	for _, p := range slices.Clone(res.ProfileDef) {
		if a := p.Ask; a != nil && res.Profiles[a.ID] == nil && s.askShare(p) > 0 {
			profiles[a.ID] = *a
			res.ProfileDef = append(res.ProfileDef, *a)
			res.Profiles[a.ID] = &ProfileStat{DoneAt: map[component.Type]float64{}}
		}
	}
	for pid, p := range profiles { // 沒有先推好、先問好的部分，資料庫要多做事
		if p.Ask != nil && p.PullWeight > 0 {
			p.PullWeight += (1 - p.PullWeight) * s.askShare(p)
			profiles[pid] = p
		}
		if p.PullJob != "" {
			p.PullWeight += (1 - p.PullWeight) * s.pushShare(profiles[p.PullJob])
			profiles[pid] = p
		}
	}
	s.defs = profiles
	viaQueue := map[string]string{} // 工作 → 本 tick 經過的佇列；做失敗會放回去重試

	// 2. 流量注入所有流量來源（多個來源平分）
	in := map[string]map[string]*bucket{}
	add := func(node, pid string, rps, lat float64) {
		if in[node] == nil {
			in[node] = map[string]*bucket{}
		}
		if in[node][pid] == nil {
			in[node][pid] = &bucket{}
		}
		in[node][pid].rps += rps
		in[node][pid].latSum += rps * lat
	}
	var sources []string
	for _, id := range s.order {
		if s.comps[id].Type == component.TrafficSource {
			sources = append(sources, id)
		}
	}
	for _, src := range sources {
		for _, tr := range s.traffic {
			add(src, tr.Profile.ID, tr.RPS*mul/float64(len(sources)), 0)
		}
	}
	if len(sources) == 0 { // 沒有來源 = 全部請求沒被接住
		for _, st := range res.Profiles {
			st.DropRPS = st.OfferedRPS
		}
	}

	// 3. 依拓撲順序處理每個節點
	inRPS := map[string]float64{}
	for _, id := range s.order {
		c := s.comps[id]
		bs := in[id]
		var total float64
		for _, b := range bs {
			total += b.rps
		}
		inRPS[id] = total

		// 各請求類型占比：本 tick 有流量用本 tick 的，否則沿用上次（積壓仍在消化）
		share := map[string]float64{}
		if total > 0 {
			for pid, b := range bs {
				share[pid] = b.rps / total
			}
			s.share[id] = share
		} else {
			share = s.share[id]
		}

		var passRPS, queueLat, lagged float64
		var byWorker map[string]float64
		shards, replicas := s.copies(c)
		nodeLat := map[string]float64{} // 各請求類型在此節點的基礎延遲（不含排隊）
		stat := NodeStat{ID: id, Type: c.Type, InRPS: total}
		if c.Type == component.TrafficSource {
			passRPS = total
		} else {
			sp, inst := specOf(c)
			capacity := sp.maxQPS * inst
			if c.Type == component.WebServer {
				capacity, nodeLat, stat.Instances = s.serverCapacity(id, sp, int(inst), share)
			} else {
				for pid := range share {
					nodeLat[pid] = sp.baseLat
				}
				switch c.Type {
				case component.MessageQueue:
					byWorker, capacity = s.pull(id, share)
				case component.Worker:
					capacity = s.workerCapacity(id, share)
				}
			}
			lost := 0.0 // 直接失敗的比例（資料庫某一片沒有主機）
			if left := s.downUntil[id] - s.t; left > 0 {
				capacity, stat.DownLeft = 0, left
			}
			if f := s.faultOf(id); f.kind != "" {
				stat.Fault, stat.FaultLeft = f.kind, f.till-s.t
				switch f.kind {
				case FaultCrash, FaultWorker, FaultIDGen:
					capacity = 0
				case FaultDBCrash:
					if replicas > 0 && s.t-f.from > FailoverSec {
						replicas--
					} else {
						lost = 1 / shards
					}
				case FaultExtSlow:
					capacity *= extSlowCapacity
					for pid := range nodeLat {
						nodeLat[pid] *= extSlowLatency
					}
				case FaultSlowDB:
					capacity *= slowDBCapacity
					for pid := range nodeLat {
						nodeLat[pid] *= slowDBLatency
					}
				}
			}
			if clustered(c.Type) {
				capacity /= s.loadPerRequest(c, share, shards, replicas)
			}
			offered := total*(1-lost)*dt + s.backlog[id]
			processed := math.Min(offered, capacity*dt)
			backlog := offered - processed
			dropped := math.Max(0, backlog-sp.maxQueue)
			backlog -= dropped
			s.backlog[id] = backlog
			if capacity > 0 {
				queueLat = backlog / capacity * 1000
			}
			if capacity > 0 && dt > 0 {
				lagged = lagStale(replicas, offered/(capacity*dt))
			}
			n, r := owned(c)
			res.CostPerSec += sp.cost * inst * n * (1 + r)
			if dt > 0 {
				passRPS = processed / dt
				stat.DropRPS = dropped/dt + total*lost
			}
			stat.Capacity, stat.Backlog, stat.MaxQueue, stat.LatencyMS = capacity, backlog, sp.maxQueue, queueLat
			for pid, f := range share {
				stat.LatencyMS += f * nodeLat[pid]
			}
			if len(share) == 0 {
				stat.LatencyMS += sp.baseLat
			}
		}

		dropRPS := stat.DropRPS
		drop := func(pid string, rps float64) {
			if q := viaQueue[pid]; q != "" && q != id { // 佇列要等工作做完才刪掉它，失敗就重來
				s.backlog[q] += rps * dt
				return
			}
			res.Profiles[pid].DropRPS += rps
		}
		for pid, frac := range share {
			p, ok := profiles[pid]
			if !ok {
				continue
			}
			ps := res.Profiles[pid]
			drop(pid, dropRPS*frac)
			if c.Type == component.MessageQueue {
				viaQueue[pid] = id
				ps.WaitMS = math.Max(ps.WaitMS, math.Min(maxWaitMS, queueLat))
				if stat.Capacity == 0 {
					ps.WaitMS = maxWaitMS
				}
			}
			out := passRPS * frac
			if out <= 0 {
				continue
			}
			lat := nodeLat[pid] + queueLat
			if b := bs[pid]; b != nil && b.rps > 0 {
				lat += b.latSum / b.rps
			}
			if p.Bot && c.Type == component.APIGateway {
				ps.DropRPS += out * botBlocked
				out *= 1 - botBlocked
			}
			if p.Async && stat.Fault == FaultExtSlow { // 做完了卻等不到回應：工作會重來，沒記錄做過就會做兩次
				late := out * extTimeout
				drop(pid, late)
				ps.DupRPS += late * (1 - s.askShare(p))
				out -= late
			}
			if p.Query && c.Type == component.Cache && s.stockLost(c) {
				ps.DropRPS += out
				continue
			}
			if p.InMemory && c.Type == component.Cache {
				ps.done(c.Type, out, lat, p)
				continue
			}
			if rate, stale := s.hits(c, p, bs); rate > 0 {
				hit := out * rate
				ps.done(c.Type, hit, lat, p)
				ps.StaleRPS += hit * stale
				out -= hit
			}
			// send 把 rps 份 p 送往下一站；沒有下一站就在這裡完成
			send := func(p Profile, rps, lat float64) {
				ps := res.Profiles[p.ID]
				next := s.route(id, p)
				if c.Type == component.LoadBalancer { // 健康檢查：停機中的後端先跳過；全倒就照送（反正都會掉）
					var up []design.Connection
					for _, e := range next {
						if !s.down(e.ToID) {
							up = append(up, e)
						}
					}
					if len(up) > 0 {
						next = up
					}
				}
				if len(next) == 0 {
					if c.Type == component.TrafficSource { // 來源沒接任何東西 = 請求沒人處理
						ps.DropRPS += rps
					} else if !p.Write && (c.Type == component.Cache && p.Cacheable || c.Type == component.CDN && p.Static) { // 未命中又沒有下游可查 = 找不到資料
						ps.DropRPS += rps
						stat.DropRPS += rps
					} else {
						ps.done(c.Type, rps, lat, p)
						if c.Type == component.Database && !p.Write {
							ps.StaleRPS += rps * lagged
						}
					}
					return
				}
				for _, e := range next {
					r := rps / float64(len(next))
					if c.Type == component.MessageQueue { // Worker 有空才來拿，能做多的拿多
						r = rps * byWorker[e.ToID] / stat.Capacity
					}
					if r <= 0 {
						continue
					}
					add(e.ToID, p.ID, r, lat)
					res.Edges = append(res.Edges, EdgeFlow{From: id, To: e.ToID, Profile: p.ID, RPS: r})
				}
			}
			if to := s.asks(id, p); len(to) > 0 {
				times, fail, wait := s.ask(p, to[0].ToID, out)
				res.Profiles[p.Ask.ID].OfferedRPS += out * times
				send(*p.Ask, out*times, 0)
				drop(pid, out*fail)
				out, lat = out*(1-fail), lat+wait
			}
			send(p, out, lat)
			if j := p.Job; j != nil && c.Type == component.WebServer && (!p.JobOptional || s.offloads(id, *j)) {
				res.Profiles[j.ID].OfferedRPS += out * p.Fan
				send(*j, out*p.Fan, 0)
			}
		}
		res.Nodes = append(res.Nodes, stat)
	}
	s.inRPS = inRPS

	for _, ps := range res.Profiles {
		if ps.DoneRPS > 0 {
			ps.AvgLatencyMS = ps.latSum / ps.DoneRPS
		}
	}
	if dt > 0 {
		s.remember(res)
	}
	s.grow(res, dt)
	s.spent += res.CostPerSec * dt
	res.CostPerSec = round2(res.CostPerSec)
	res.Spent = s.spent
	res.Code = s.latest

	// 4. 規則與勝負
	for _, r := range s.rules {
		ok, detail := r.Check(res)
		st := RuleStatus{ID: r.ID, Text: r.Text, OK: ok, Detail: detail}
		if ok {
			delete(s.redSince, r.ID)
		} else {
			since, seen := s.redSince[r.ID]
			if !seen {
				since = s.t
				s.redSince[r.ID] = since
			}
			st.GraceLeft = math.Max(0, s.level.GraceSec-(s.t-since))
			if s.status == "running" && s.t-since > s.level.GraceSec {
				s.status, s.failReason = "failed", r.Text+"："+detail
			}
		}
		res.Rules = append(res.Rules, st)
	}
	if s.status == "running" && s.t >= s.level.DurationSec {
		s.status = "won"
	}
	res.Status, res.FailReason = s.status, s.failReason
	if s.status == "won" {
		res.Stars = 1
		if s.spent <= s.level.StarCost {
			res.Stars++
		}
		if res.OverallSat >= s.level.StarSat {
			res.Stars++
		}
	}
	return res
}

// down：節點正在停機（當機、開機、換規格，或伺服器每台都在部署）
func (s *Sim) down(id string) bool {
	if s.downUntil[id] > s.t || slices.Contains([]FaultKind{FaultCrash, FaultWorker}, s.faultOf(id).kind) {
		return true
	}
	ins := s.inst[id]
	for _, in := range ins {
		if in.pending == nil || s.t >= in.deployUntil {
			return false
		}
	}
	return len(ins) > 0
}

func (ps *ProfileStat) done(t component.Type, rps, lat float64, p Profile) {
	if t != component.CDN {
		lat += p.FarMS
	}
	ps.DoneRPS += rps
	ps.latSum += rps * lat
	ps.DoneAt[t] += rps
	ps.MaxLatencyMS = math.Max(ps.MaxLatencyMS, lat)
}

// grow 依本 tick 的使用者體驗調整之後的流量（口碑效應）
func (s *Sim) grow(res *TickResult, dt float64) {
	g := s.level.Growth
	var happyAll, offeredAll float64
	for i := range s.traffic {
		if s.traffic[i].Profile.Bot {
			continue
		}
		ps := res.Profiles[s.traffic[i].Profile.ID]
		happy, unhappy := ps.DoneRPS, ps.DropRPS
		if g != nil && ps.AvgLatencyMS > g.SlowMS {
			happy, unhappy = 0, unhappy+happy
		}
		happyAll += happy
		offeredAll += ps.OfferedRPS
		if g != nil {
			delta := happy*g.PerHappy - unhappy*g.PerUnhappy
			res.GrowthRPS += delta
			s.traffic[i].RPS = math.Max(0, s.traffic[i].RPS+delta*dt)
		}
	}
	s.happySum += math.Min(happyAll, offeredAll) * dt
	s.offeredSum += offeredAll * dt
	res.Satisfaction, res.OverallSat = 1, 1
	if s.offeredSum > 0 {
		res.OverallSat = s.happySum / s.offeredSum
	}
	if offeredAll > 0 {
		res.Satisfaction = math.Min(1, happyAll/offeredAll)
	}
}

func (s *Sim) apply(ev Event) {
	for _, id := range ev.Remove {
		for i, r := range s.rules {
			if r.ID == id {
				s.rules = append(s.rules[:i], s.rules[i+1:]...)
				delete(s.redSince, id)
				break
			}
		}
	}
	s.rules = append(s.rules, ev.Add...)
	for _, tr := range ev.Traffic {
		if ev.AtSec > 0 { // 開場流量直接到位，之後的流量用爬升的
			s.ramps = append(s.ramps, ramp{tr.Profile.ID, tr.RPS / RampSec, ev.AtSec, ev.AtSec + RampSec})
			tr.RPS = 0
		}
		merged := false
		for i := range s.traffic {
			if s.traffic[i].Profile.ID == tr.Profile.ID {
				s.traffic[i].RPS += tr.RPS
				merged = true
			}
		}
		if !merged {
			s.traffic = append(s.traffic, tr)
		}
	}
	if ev.Meteor != nil {
		s.meteorMul, s.meteorUntil = ev.Meteor.Multiplier, s.t+ev.Meteor.DurationSec
	}
	if ev.Fault != nil {
		s.startFault(*ev.Fault)
	}
}

func round2(x float64) float64 { return math.Round(x*100) / 100 }
