package sim

import (
	"math"
	"strings"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
	"testing"
)

// sized 建出 入口 → 伺服器 → 資料庫；"L" = 兩台都 L，"L/M" = 伺服器 L、資料庫 M
func sized(size string) *design.Design {
	srv, db, ok := strings.Cut(size, "/")
	if !ok {
		db = srv
	}
	return &design.Design{
		Components: []component.Component{
			comp("u", component.TrafficSource, nil),
			comp("s", component.WebServer, component.Metadata{"size": srv}),
			comp("db", component.Database, component.Metadata{"size": db}),
		},
		Connections: []design.Connection{conn("u", "s", ""), conn("s", "db", "")},
	}
}

// play 依時間表換機器大小（秒 → 規格），玩完一關
func play(t *testing.T, level, start string, plan map[float64]string) *TickResult {
	t.Helper()
	l, err := LevelByID(level)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(l, sized(start))
	if err != nil {
		t.Fatal(err)
	}
	var r *TickResult
	for r == nil || r.Status == "running" {
		r = s.Tick(0.1)
		for at, size := range plan {
			if near(r.T, at) {
				s.SetDesign(sized(size))
			}
		}
	}
	return r
}

func TestResizeCausesDowntimeButNotBeforeStart(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 5}), sized("S"))
	s.SetDesign(sized("M")) // 上線前改規格：不停機
	r := step(s, 1)
	if r.Profiles[readPost.ID].DoneRPS < 4.9 || r.Nodes[1].Capacity != 40 {
		t.Fatalf("pre-start resize should be free, got %+v cap=%v", r.Profiles[readPost.ID], r.Nodes[1].Capacity)
	}
	s.SetDesign(sized("L"))
	if r = step(s, 1); r.Nodes[1].Capacity != 0 {
		t.Fatalf("resizing server should be down, cap=%v", r.Nodes[1].Capacity)
	}
	if r = step(s, ResizeSec); r.Nodes[1].Capacity != 100 || !near(r.CostPerSec, 0.15+0.24) { // 伺服器 L + 資料庫 L
		t.Fatalf("after resize want L (100 qps, $0.15), got cap=%v cost=%v", r.Nodes[1].Capacity, r.CostPerSec)
	}
}

// 第 1 章（連續）的代表玩法：提早跟著流量升降三星；反應太慢掉滿意度、升了不降或全程 XL 太貴各少一顆
var ch1Follow = map[float64]string{165: "M/M", 300: "L/M", 415: "L/L", 665: "M/M", 705: "L/L", 825: "M/M", 940: "XL/L", 995: "L/M", 1045: "L/L", 1110: "XL/L", 1165: "L/L"}

func TestChapter1Strategies(t *testing.T) {
	cases := []struct {
		name, start string
		plan        map[float64]string
		want        string
		stars       int
	}{
		{"不升級", "S/S", nil, "failed", 0},
		{"只升伺服器（找不到資料庫瓶頸）", "S/S", map[float64]string{165: "M/M", 300: "L/M", 415: "XL/M"}, "failed", 0},
		{"提早跟著流量升降", "S/S", ch1Follow, "won", 3},
		{"流量來了才升（停機掉滿意度）", "S/S", map[float64]string{185: "M/M", 320: "L/M", 440: "L/L", 665: "M/M", 725: "L/L", 825: "M/M", 960: "XL/L", 995: "L/M", 1065: "L/L", 1130: "XL/XL", 1165: "L/L"}, "won", 2},
		{"升了不降（太貴）", "S/S", map[float64]string{165: "M/M", 300: "L/M", 415: "L/L", 945: "XL/L", 1115: "XL/XL"}, "won", 2},
		{"全程 XL", "XL/XL", nil, "won", 2},
	}
	for _, c := range cases {
		r := play(t, "1", c.start, c.plan)
		t.Logf("%s: %s t=%.0f sat=%.3f spent=$%.1f %d★ %s", c.name, r.Status, r.T, r.OverallSat, r.Spent, r.Stars, r.FailReason)
		if r.Status != c.want || r.Stars != c.stars {
			t.Errorf("%s: want %s/%d★, got %s/%d★", c.name, c.want, c.stars, r.Status, r.Stars)
		}
	}
}

func TestCheckpointRestore(t *testing.T) {
	l, _ := LevelByID("1")
	s, _ := New(l, sized("S/S"))
	if err := s.Restore(); err == nil {
		t.Fatal("restore before any checkpoint should fail")
	}
	r := step(s, 160) // 過了「讀者變多」存檔點（150s），架構還是 S/S
	if r.Checkpoint != "" {
		t.Fatalf("checkpoint should only be reported on the tick it happens")
	}
	spentAt150 := 0.0
	{
		probe, _ := New(l, sized("S/S"))
		spentAt150 = step(probe, 150).Spent
	}
	s.SetDesign(sized("M/S")) // 資料庫太小，下一個存檔點（390s）前就會失敗
	for r.Status == "running" {
		r = s.Tick(0.1)
	}
	if err := s.Restore(); err != nil {
		t.Fatal(err)
	}
	r = s.Tick(0)
	if r.Status != "running" || r.T < 150 || r.T > 150.2 || math.Abs(r.Spent-spentAt150) > 0.05 { // 存檔在跨過 150s 的那個 tick
		t.Fatalf("want running at t=150 spent=%.2f, got %s t=%.1f spent=%.2f", spentAt150, r.Status, r.T, r.Spent)
	}
	if r.Nodes[1].Capacity != 10 { // 架構回到存檔時的 S
		t.Fatalf("design should be restored to S, cap=%v", r.Nodes[1].Capacity)
	}
	if err := s.Restore(); err != nil { // 同一個存檔點可以一直重來
		t.Fatal(err)
	}
}

func TestForecastAndRamp(t *testing.T) {
	l := trafficLevel(Traffic{readPost, 2})
	l.Events = append(l.Events, Event{AtSec: 30, Forecast: "要變多了", Traffic: []Traffic{{readPost, 20}}})
	s, _ := New(l, sized("XL"))
	if r := step(s, 5); len(r.Upcoming) != 0 {
		t.Fatalf("forecast too early: %+v", r.Upcoming)
	}
	if r := step(s, 10); len(r.Upcoming) != 1 || !near(r.Upcoming[0].InSec, 15) {
		t.Fatalf("want forecast 15s ahead at t=15, got %+v", r.Upcoming)
	}
	step(s, 15) // t=30：事件觸發
	if r := step(s, RampSec/2); !near(r.Profiles[readPost.ID].OfferedRPS, 12) {
		t.Fatalf("halfway through ramp want 12 rps, got %v", r.Profiles[readPost.ID].OfferedRPS)
	}
	if r := step(s, RampSec); !near(r.Profiles[readPost.ID].OfferedRPS, 22) || len(r.Upcoming) != 0 {
		t.Fatalf("after ramp want 22 rps and no forecast, got %v %+v", r.Profiles[readPost.ID].OfferedRPS, r.Upcoming)
	}
}

func TestDatabaseResizeCausesDowntime(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 5}), sized("M"))
	step(s, 1)
	s.SetDesign(sized("M/L"))
	if r := step(s, 1); r.Nodes[2].Capacity != 0 || r.Nodes[2].DownLeft <= 0 {
		t.Fatalf("resizing database should be down, got %+v", r.Nodes[2])
	}
	if r := step(s, ResizeSec); r.Nodes[2].Capacity != 150 {
		t.Fatalf("after resize want DB L = 150 qps, got %v", r.Nodes[2].Capacity)
	}
}

// LB 有健康檢查：後端停機（換規格）時不再往那台送，恢復後再平分；沒有 LB 就沒有這層保護
func TestLoadBalancerSkipsDownBackend(t *testing.T) {
	d := func(size1 string) *design.Design {
		return &design.Design{
			Components: []component.Component{
				comp("u", component.TrafficSource, nil),
				comp("lb", component.LoadBalancer, nil),
				comp("s1", component.WebServer, component.Metadata{"size": size1}),
				comp("s2", component.WebServer, component.Metadata{"size": "M"}),
			},
			Connections: []design.Connection{conn("u", "lb", ""), conn("lb", "s1", ""), conn("lb", "s2", "")},
		}
	}
	toS1 := func(r *TickResult) (rps float64) {
		for _, e := range r.Edges {
			if e.From == "lb" && e.To == "s1" {
				rps += e.RPS
			}
		}
		return
	}
	s, _ := New(trafficLevel(Traffic{readPost, 10}), d("M"))
	if r := step(s, 1); !near(toS1(r), 5) {
		t.Fatalf("healthy: want even split 5 rps to s1, got %v", toS1(r))
	}
	s.SetDesign(d("L"))
	if r := step(s, 1); toS1(r) != 0 || r.Profiles[readPost.ID].DropRPS > 0 {
		t.Fatalf("s1 down: want 0 rps to s1 and no drops, got %v drop=%v", toS1(r), r.Profiles[readPost.ID].DropRPS)
	}
	if r := step(s, ResizeSec); !near(toS1(r), 5) {
		t.Fatalf("s1 back: want even split again, got %v", toS1(r))
	}
}
