package sim

import (
	"fmt"
	"runtime/debug"
	"sync/atomic"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
	"testing"
)

// fleet 建出 入口 → LB → 多台伺服器 →（快取 →）資料庫；sizes 每個元素是一台伺服器的規格
func fleet(db string, cache bool, sizes ...string) *design.Design {
	d := &design.Design{Components: []component.Component{
		comp("u", component.TrafficSource, nil), comp("lb", component.LoadBalancer, nil), comp("db", component.Database, component.Metadata{"size": db}),
	}, Connections: []design.Connection{conn("u", "lb", "")}}
	if cache {
		d.Components = append(d.Components, comp("c", component.Cache, nil))
		d.Connections = append(d.Connections, conn("c", "db", ""))
	}
	for i, sz := range sizes {
		id := fmt.Sprintf("s%d", i+1)
		d.Components = append(d.Components, comp(id, component.WebServer, component.Metadata{"size": sz}))
		d.Connections = append(d.Connections, conn("lb", id, ""))
		if cache {
			d.Connections = append(d.Connections, conn(id, "c", "read"), conn(id, "db", "write"))
		} else {
			d.Connections = append(d.Connections, conn(id, "db", ""))
		}
	}
	return d
}

func finish(t *testing.T, l *Level, d *design.Design, plan map[float64]*design.Design) *TickResult {
	t.Helper()
	s, err := New(l, d)
	if err != nil {
		t.Fatal(err)
	}
	var r *TickResult
	for r == nil || r.Status == "running" {
		r = s.Tick(0.1)
		for at, next := range plan {
			if near(r.T, at) {
				if err := s.SetDesign(next); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	return r
}

func faultLevel(rps float64, k FaultKind) *Level {
	l := trafficLevel(Traffic{readPost, rps})
	l.Events = append(l.Events, Event{AtSec: 10, Fault: &Fault{Kind: k, DurationSec: 20}})
	return l
}

func TestCrashTakesOneServerDownThenRecovers(t *testing.T) {
	s, _ := New(faultLevel(60, FaultCrash), fleet("L", false, "M", "M"))
	r := step(s, 12)
	a, b := nodeStat(r, "s1"), nodeStat(r, "s2")
	if a.Capacity+b.Capacity != 40 {
		t.Fatalf("exactly one server should be down, got %v / %v", a.Capacity, b.Capacity)
	}
	if a.Fault+b.Fault != FaultCrash {
		t.Fatalf("crashed node should report its fault, got %q %q", a.Fault, b.Fault)
	}
	if r = step(s, 20); nodeStat(r, "s1").Capacity != 40 || nodeStat(r, "s2").Capacity != 40 {
		t.Fatal("both servers should be back")
	}
}

func TestCrashPicksBusiestOrNth(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 10}), fleet("L", false, "M", "M", "M"))
	step(s, 1)
	s.inRPS["s2"] = 99
	s.startFault(Fault{Kind: FaultCrash, DurationSec: 5})
	s.startFault(Fault{Kind: FaultCrash, DurationSec: 5, Pick: 6}) // 三台循環數到第 6 個 = 第 3 台
	if len(s.faults) != 2 || s.faults["s2"].kind == "" || s.faults["s3"].kind == "" {
		t.Fatalf("want s2 and s3 crashed, got %+v", s.faults)
	}
}

func TestSlowDB(t *testing.T) {
	s, _ := New(faultLevel(5, FaultSlowDB), sized("M"))
	if r := step(s, 12); !near(nodeStat(r, "db").Capacity, 18) || !near(nodeStat(r, "db").LatencyMS, 60) {
		t.Fatalf("slow db want 18 qps / 60ms, got %+v", nodeStat(r, "db"))
	}
	if r := step(s, 20); !near(nodeStat(r, "db").Capacity, 60) {
		t.Fatal("db should recover")
	}
}

func TestCacheFlushRecoversGradually(t *testing.T) {
	s, _ := New(faultLevel(100, FaultCacheFlush), fleet("XL", true, "XL"))
	step(s, 10)
	for _, c := range []struct{ wait, db float64 }{{0, 100}, {10, 60}, {11, 20}} { // 命中率 0 → 40% → 80%
		if r := step(s, c.wait+0.1); nodeStat(r, "db").InRPS < c.db-1.5 || nodeStat(r, "db").InRPS > c.db+1.5 {
			t.Fatalf("t=%.1f want ~%v rps to db, got %v", r.T, c.db, nodeStat(r, "db").InRPS)
		}
	}
}

func TestFaultWithoutTargetIsHarmless(t *testing.T) {
	s, _ := New(faultLevel(5, FaultCacheFlush), sized("M"))
	if r := step(s, 15); r.Profiles[readPost.ID].DropRPS != 0 || len(s.faults) != 0 {
		t.Fatalf("no cache, nothing should happen: %+v", s.faults)
	}
}

func TestRestoreKeepsFaultState(t *testing.T) {
	l := faultLevel(5, FaultCrash)
	l.Checkpoints = []Checkpoint{{AtSec: 5, Title: "前"}, {AtSec: 15, Title: "中"}}
	s, _ := New(l, sized("M"))
	step(s, 12)
	s.Restore()
	if r := s.Tick(0.1); nodeStat(r, "s").Capacity != 40 {
		t.Fatal("restored before the crash, server should be up")
	}
	step(s, 30) // 過了當機，存檔點在當機中
	s.Restore()
	if r := s.Tick(0.1); nodeStat(r, "s").Fault != FaultCrash {
		t.Fatal("restored mid-crash, server should be down")
	}
}

func TestNewMachinesNeedBootTimeAfterStart(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 5}), fleet("L", false, "M"))
	if r := step(s, 1); nodeStat(r, "s1").Capacity != 40 {
		t.Fatal("machines placed before start should be ready")
	}
	s.SetDesign(fleet("L", false, "M", "M"))
	if r := step(s, 1); nodeStat(r, "s2").Capacity != 0 || nodeStat(r, "s2").InRPS != 0 {
		t.Fatalf("new server should be booting and skipped by LB, got %+v", nodeStat(r, "s2"))
	}
	if r := step(s, BootSec); nodeStat(r, "s2").Capacity != 40 {
		t.Fatal("new server should be ready after boot")
	}
}

func TestCacheMissWithoutUpstreamIsDropped(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 10}), &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("c", component.Cache, nil)},
		Connections: []design.Connection{conn("u", "c", "")},
	})
	if r := step(s, 1); !near(r.Profiles[readPost.ID].DropRPS, 2) || !near(nodeStat(r, "c").DropRPS, 2) {
		t.Fatalf("20%% misses should drop, got %v", r.Profiles[readPost.ID].DropRPS)
	}
}

func TestChapter2Strategies(t *testing.T) {
	L := func(db string, n int) *design.Design {
		sizes := make([]string, n)
		for i := range sizes {
			sizes[i] = "L"
		}
		return fleet(db, false, sizes...)
	}
	cases := []struct {
		name  string
		start *design.Design
		plan  map[float64]*design.Design
		want  string
		stars int
	}{
		{"一台 XL", fleet("XL", false, "XL"), nil, "failed", 0},
		{"多台但沒有備援", L("XL", 3), nil, "failed", 0},
		{"跟著流量加減台數並留備援", L("L", 2), map[float64]*design.Design{85: L("XL", 2), 145: L("XL", 3), 270: L("L", 2), 322: L("XL", 3), 480: L("XL", 4)}, "won", 3},
		{"一開始就 6 台", L("XL", 6), nil, "won", 2},
	}
	for _, c := range cases {
		l, _ := LevelByID("2")
		r := finish(t, l, c.start, c.plan)
		t.Logf("%s: %s t=%.0f sat=%.4f spent=$%.1f %d★ rps=%.0f %s", c.name, r.Status, r.T, r.OverallSat, r.Spent, r.Stars, r.Profiles[readPost.ID].OfferedRPS, r.FailReason)
		if r.Status != c.want || r.Stars != c.stars {
			t.Errorf("%s: want %s/%d★, got %s/%d★", c.name, c.want, c.stars, r.Status, r.Stars)
		}
	}
}

func TestTinyURLAcrossSeeds(t *testing.T) {
	const seeds = 100
	defer debug.SetGCPercent(debug.SetGCPercent(1000)) // 每個 tick 都配置大量短命物件，預設值會讓 GC 佔掉大半時間
	sturdy := fleet("XL", true, "L", "L", "L", "L", "L", "L")
	lean := map[float64]*design.Design{50: fleet("L", true, "L", "L", "L"), 140: fleet("XL", true, "L", "L", "L", "L"), 240: sturdy}
	var three atomic.Int32
	t.Run("seeds", func(t *testing.T) { // 各種子互不相依，平行跑
		for seed := range int64(seeds) {
			t.Run(fmt.Sprint(seed), func(t *testing.T) {
				t.Parallel()
				play := func(d *design.Design, plan map[float64]*design.Design) *TickResult {
					l, _ := LevelByID("tinyurl")
					l.Randomize(seed)
					return finish(t, l, d, plan)
				}
				if r := play(sturdy, nil); r.Status != "won" || r.Stars != 2 {
					t.Errorf("一開始就放滿應該過關但太貴，got %s %d★ $%.0f %s", r.Status, r.Stars, r.Spent, r.FailReason)
				}
				if r := play(fleet("XL", true, "XL"), nil); r.Status != "failed" {
					t.Errorf("單台伺服器應該失敗")
				}
				if r := play(fleet("L", true, "L", "L"), lean); r.Stars == 3 {
					three.Add(1)
				}
			})
		}
	})
	if three.Load() < seeds*8/10 {
		t.Errorf("跟著流量擴充通常要能拿三星，got %d/%d", three.Load(), seeds)
	}
	t.Logf("three stars: %d/%d", three.Load(), seeds)
}

func TestRandomizeIsReproducibleAndCoversEveryIncident(t *testing.T) {
	kinds := func(seed int64) (string, int) {
		l, _ := LevelByID("tinyurl")
		l.Randomize(seed)
		out, n := "", 0
		for _, e := range l.Events {
			if e.Meteor != nil {
				out, n = out+fmt.Sprintf("meteor@%v ", e.AtSec), n+1
			} else if e.Fault != nil {
				out, n = out+fmt.Sprintf("%s@%v ", e.Fault.Kind, e.AtSec), n+1
			}
		}
		return out, n
	}
	a, n := kinds(1)
	b, _ := kinds(1)
	c, _ := kinds(2)
	if a != b || a == c || n != 4 {
		t.Fatalf("same seed same plan, other seed differs, 4 incidents: %q %q %q", a, b, c)
	}
}
