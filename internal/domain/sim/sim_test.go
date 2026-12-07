package sim

import (
	"math"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
	"testing"
)

func comp(id string, t component.Type, props component.Metadata) component.Component {
	return component.Component{ID: id, Type: t, Properties: props}
}

func conn(from, to, tt string) design.Connection {
	return design.Connection{FromID: from, ToID: to, TrafficType: tt}
}

// 只放流量、不含規則的關卡，方便單測引擎
func trafficLevel(tr ...Traffic) *Level {
	return &Level{DurationSec: 1e9, GraceSec: 1e9, Events: []Event{{AtSec: 0, Traffic: tr}}}
}

func run(t *testing.T, l *Level, d *design.Design, secs float64) *TickResult {
	t.Helper()
	s, err := New(l, d)
	if err != nil {
		t.Fatal(err)
	}
	var r *TickResult
	for i := 0; i < int(secs*10); i++ {
		r = s.Tick(0.1)
	}
	return r
}

func near(a, b float64) bool { return math.Abs(a-b) < 0.01 }

func TestServerUnderCapacityServesAll(t *testing.T) {
	d := &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("s", component.WebServer, nil)},
		Connections: []design.Connection{conn("u", "s", "")},
	}
	r := run(t, trafficLevel(Traffic{readPost, 10}), d, 5)
	ps := r.Profiles[readPost.ID]
	if !near(ps.DoneRPS, 10) || ps.DropRPS != 0 || !near(ps.AvgLatencyMS, 30) {
		t.Fatalf("got %+v", ps)
	}
	if !near(r.CostPerSec, 0.05) {
		t.Fatalf("cost %v", r.CostPerSec)
	}
}

func TestOverloadQueuesThenDrops(t *testing.T) {
	d := &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("s", component.WebServer, nil)},
		Connections: []design.Connection{conn("u", "s", "")},
	}
	// 100 rps 進容量 40 的伺服器：積壓 80 滿後開始丟，穩態丟 60 rps
	r := run(t, trafficLevel(Traffic{readPost, 100}), d, 10)
	ps := r.Profiles[readPost.ID]
	if !near(ps.DoneRPS, 40) || !near(ps.DropRPS, 60) {
		t.Fatalf("got done=%v drop=%v", ps.DoneRPS, ps.DropRPS)
	}
	if ps.AvgLatencyMS < 2000 { // 30ms + 80/40 秒排隊
		t.Fatalf("latency should include queue wait, got %v", ps.AvgLatencyMS)
	}
	// 加到 3 台就撐得住，積壓會消化掉
	d.Components[1].Properties = component.Metadata{"instances": 3}
	r = run(t, trafficLevel(Traffic{readPost, 100}), d, 10)
	if ps := r.Profiles[readPost.ID]; ps.DropRPS != 0 || !near(r.CostPerSec, 0.15) {
		t.Fatalf("got %+v cost=%v", ps, r.CostPerSec)
	}
}

func TestRoutingByRequestContent(t *testing.T) {
	d := &design.Design{
		Components: []component.Component{
			comp("u", component.TrafficSource, nil), comp("s", component.WebServer, nil),
			comp("c", component.Cache, nil), comp("db", component.Database, nil),
		},
		Connections: []design.Connection{
			conn("u", "s", ""), conn("s", "c", "read"), conn("s", "db", "write"), conn("c", "db", ""),
		},
	}
	r := run(t, trafficLevel(Traffic{readPost, 10}, Traffic{writeComment, 2}), d, 5)
	read, write := r.Profiles[readPost.ID], r.Profiles[writeComment.ID]
	// 讀：80% 在快取命中，20% 落到資料庫
	if !near(read.DoneAt[component.Cache], 8) || !near(read.DoneAt[component.Database], 2) {
		t.Fatalf("read done at %v", read.DoneAt)
	}
	// 寫：不經快取，全部到資料庫
	if !near(write.DoneAt[component.Database], 2) || write.DoneAt[component.Cache] != 0 {
		t.Fatalf("write done at %v", write.DoneAt)
	}
	// 資料庫收到 2 讀 + 2 寫
	for _, n := range r.Nodes {
		if n.ID == "db" && !near(n.InRPS, 4) {
			t.Fatalf("db in %v", n.InRPS)
		}
	}
	// 路徑前綴：/comments 走另一台
	d.Connections = []design.Connection{conn("u", "s", "/posts"), conn("u", "db", "/comments")}
	r = run(t, trafficLevel(Traffic{readPost, 10}, Traffic{writeComment, 2}), d, 1)
	if !near(r.Profiles[writeComment.ID].DoneAt[component.Database], 2) || !near(r.Profiles[readPost.ID].DoneAt[component.WebServer], 10) {
		t.Fatalf("path routing failed: %+v %+v", r.Profiles[readPost.ID].DoneAt, r.Profiles[writeComment.ID].DoneAt)
	}
}

func TestCycleRejected(t *testing.T) {
	d := &design.Design{
		Components:  []component.Component{comp("a", component.WebServer, nil), comp("b", component.WebServer, nil)},
		Connections: []design.Connection{conn("a", "b", ""), conn("b", "a", "")},
	}
	if _, err := New(trafficLevel(), d); err == nil {
		t.Fatal("expected cycle error")
	}
}

func TestRuleGraceAndRemoval(t *testing.T) {
	l := &Level{DurationSec: 100, GraceSec: 5, Events: []Event{
		{AtSec: 0, Add: []Rule{MaxCost("b", "預算", 0.01)}},
		{AtSec: 3, Remove: []string{"b"}}, // 寬限期內被移除 → 不失敗
		{AtSec: 10, Add: []Rule{MaxCost("b2", "預算2", 0.01)}},
	}}
	d := &design.Design{Components: []component.Component{comp("s", component.WebServer, nil)}}
	s, _ := New(l, d)
	var r *TickResult
	for i := 0; i < 140; i++ {
		r = s.Tick(0.1)
	}
	if r.Status != "running" {
		t.Fatalf("should survive removed rule, got %s %s", r.Status, r.FailReason)
	}
	for i := 0; i < 20; i++ {
		r = s.Tick(0.1)
	}
	if r.Status != "failed" || r.FailReason == "" {
		t.Fatalf("expected fail after grace, got %s", r.Status)
	}
}

func playComments(t *testing.T, d *design.Design) *TickResult {
	t.Helper()
	l, _ := LevelByID("comments")
	s, err := New(l, d)
	if err != nil {
		t.Fatal(err)
	}
	var r *TickResult
	for r == nil || r.Status == "running" {
		r = s.Tick(0.1)
	}
	return r
}

func TestCommentsNaiveDesignFails(t *testing.T) {
	// 只有一台伺服器：留言沒寫進資料庫
	d := &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("s", component.WebServer, nil)},
		Connections: []design.Connection{conn("u", "s", "")},
	}
	if r := playComments(t, d); r.Status != "failed" || r.T > 80 {
		t.Fatalf("naive design should fail soon after t=60, got %s at %.0f", r.Status, r.T)
	}
}

func TestCommentsNoCacheFailsOnMeteor(t *testing.T) {
	d := &design.Design{
		Components: []component.Component{
			comp("u", component.TrafficSource, nil), comp("s", component.WebServer, component.Metadata{"instances": 2}),
			comp("db", component.Database, nil),
		},
		Connections: []design.Connection{conn("u", "s", ""), conn("s", "db", "")},
	}
	r := playComments(t, d)
	if r.Status != "failed" || r.T < 180 {
		t.Fatalf("no-cache design should survive until meteor then fail, got %s at %.0f: %s", r.Status, r.T, r.FailReason)
	}
}

func TestCommentsGoodDesignWins(t *testing.T) {
	d := &design.Design{
		Components: []component.Component{
			comp("u", component.TrafficSource, nil), comp("s", component.WebServer, component.Metadata{"instances": 2}),
			comp("c", component.Cache, nil), comp("db", component.Database, nil),
		},
		Connections: []design.Connection{
			conn("u", "s", ""), conn("s", "c", "read"), conn("s", "db", "write"), conn("c", "db", ""),
		},
	}
	r := playComments(t, d)
	if r.Status != "won" || r.Stars < 1 {
		t.Fatalf("good design should win, got %s at %.0f: %s", r.Status, r.T, r.FailReason)
	}
	t.Logf("sat=%.3f spent $%.2f, stars %d", r.OverallSat, r.Spent, r.Stars)
}

func TestCommentsScaleOnlyForMeteorGetsThreeStars(t *testing.T) {
	mk := func(servers int) *design.Design {
		return &design.Design{
			Components: []component.Component{
				comp("u", component.TrafficSource, nil), comp("s", component.WebServer, component.Metadata{"instances": servers}),
				comp("c", component.Cache, nil), comp("db", component.Database, nil),
			},
			Connections: []design.Connection{
				conn("u", "s", ""), conn("s", "c", "read"), conn("s", "db", "write"), conn("c", "db", ""),
			},
		}
	}
	l, _ := LevelByID("comments")
	s, _ := New(l, mk(1))
	var r *TickResult
	for r == nil || r.Status == "running" {
		r = s.Tick(0.1)
		switch {
		case near(r.T, 178): // 隕石前加開
			s.SetDesign(mk(2))
		case near(r.T, 212): // 隕石後縮回
			s.SetDesign(mk(1))
		}
	}
	t.Logf("sat=%.3f spent=$%.2f", r.OverallSat, r.Spent)
	if r.Status != "won" || r.Stars != 3 {
		t.Fatalf("got %s stars=%d spent=%.2f %s", r.Status, r.Stars, r.Spent, r.FailReason)
	}
}

func TestGrowthHappyGrowsUnhappyShrinks(t *testing.T) {
	d := &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("s", component.WebServer, nil)},
		Connections: []design.Connection{conn("u", "s", "")},
	}
	g := &Growth{PerHappy: 0.01, PerUnhappy: 0.05, SlowMS: 500}

	// 10 rps 進容量 40：全部滿意 → 流量成長（每秒 +10×0.01 = +0.1 rps，60 秒後約 18 rps）
	l := trafficLevel(Traffic{readPost, 10})
	l.Growth = g
	r := run(t, l, d, 60)
	if got := r.Profiles[readPost.ID].OfferedRPS; got < 15 || r.Satisfaction < 0.99 {
		t.Fatalf("happy users should bring more traffic, got %.1f rps sat=%.2f", got, r.Satisfaction)
	}

	// 100 rps 進容量 40：大量丟棄 → 使用者流失，最後穩定在伺服器撐得住附近
	l = trafficLevel(Traffic{readPost, 100})
	l.Growth = g
	r = run(t, l, d, 120)
	if got := r.Profiles[readPost.ID].OfferedRPS; got > 60 {
		t.Fatalf("unhappy users should leave, got %.1f rps", got)
	}
}

func serverDesign(instances int) *design.Design {
	return &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("s", component.WebServer, component.Metadata{"instances": instances})},
		Connections: []design.Connection{conn("u", "s", "")},
	}
}

func step(s *Sim, secs float64) (r *TickResult) {
	for i := 0; i < int(secs*10+0.5); i++ {
		r = s.Tick(0.1)
	}
	return r
}

func nodeStat(r *TickResult, id string) NodeStat {
	for _, n := range r.Nodes {
		if n.ID == id {
			return n
		}
	}
	return NodeStat{}
}

func TestCodeMustBeDeployedAndDeployTakesServerOffline(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 10}), serverDesign(2))
	step(s, 1)
	if err := s.BuyCode(readPost.ID, High); err != nil {
		t.Fatal(err)
	}
	r := step(s, 1)
	if !near(nodeStat(r, "s").Capacity, 80) || !near(r.Spent, 10+0.1*2) { // 買了但還沒部署：容量不變，花費一次性 +$10
		t.Fatalf("cap=%v spent=%v", nodeStat(r, "s").Capacity, r.Spent)
	}
	if err := s.Deploy("s", []int{0}); err != nil { // 滾動部署：先換第 1 台
		t.Fatal(err)
	}
	r = step(s, 1)
	if ns := nodeStat(r, "s"); !near(ns.Capacity, 40) || ns.Instances[0].DeployLeft <= 0 {
		t.Fatalf("deploying instance should be offline: %+v", ns)
	}
	r = step(s, DeploySec)
	if ns := nodeStat(r, "s"); !near(ns.Capacity, 40*2.5+40) || ns.Instances[0].Code[readPost.ID] != High || ns.Instances[1].Code != nil {
		t.Fatalf("after deploy: %+v", ns)
	}
	if ps := r.Profiles[readPost.ID]; !near(ps.AvgLatencyMS, 30*(100*0.5+40*1)/140) { // 延遲依各台容量加權
		t.Fatalf("latency %v", ps.AvgLatencyMS)
	}
}

func TestCodeEfficiencyPerRequestType(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 10}, Traffic{writeComment, 10}), serverDesign(1))
	step(s, 0.1) // 時間軸第 0 秒的事件才會帶入流量
	if err := s.BuyCode(readPost.ID, High); err != nil {
		t.Fatal(err)
	}
	if err := s.BuyCode(readPost.ID, Mid); err == nil {
		t.Fatal("downgrade should be rejected")
	}
	s.Deploy("s", []int{0})
	r := step(s, DeploySec+5) // 唯一一台在部署＝停機，積壓要幾秒才消化完
	// 讀寫各半：每個請求平均耗時 0.5/2.5 + 0.5/1 = 0.7 個基準請求
	if ns := nodeStat(r, "s"); !near(ns.Capacity, 40/0.7) {
		t.Fatalf("cap %v", ns.Capacity)
	}
	if !near(r.Profiles[readPost.ID].AvgLatencyMS, 15) || !near(r.Profiles[writeComment.ID].AvgLatencyMS, 30) {
		t.Fatalf("read %v write %v", r.Profiles[readPost.ID].AvgLatencyMS, r.Profiles[writeComment.ID].AvgLatencyMS)
	}
	if err := s.Deploy("s", []int{1}); err == nil {
		t.Fatal("deploy to missing instance should fail")
	}
	if err := s.Deploy("u", []int{0}); err == nil {
		t.Fatal("deploy to non-server should fail")
	}
}
