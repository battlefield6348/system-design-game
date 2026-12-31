package sim

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"sync/atomic"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
	"testing"
)

func dbOnly(db component.Metadata) *design.Design {
	return &design.Design{Components: []component.Component{comp("u", component.TrafficSource, nil), comp("db", component.Database, db)}, Connections: []design.Connection{conn("u", "db", "")}}
}

func TestReplicasScaleReadsShardsScaleWritesHotKeyScalesNeither(t *testing.T) {
	hot := readPost
	hot.ID, hot.Hot = "hot", 1
	capOf := func(p Profile, shards, replicas int) float64 {
		s, _ := New(trafficLevel(Traffic{p, 10}), dbOnly(component.Metadata{"size": "M", "shards": shards, "replicas": replicas}))
		return nodeStat(step(s, 1), "db").Capacity
	}
	for _, c := range []struct {
		name             string
		p                Profile
		shards, replicas int
		want             float64
	}{
		{"單台讀", readPost, 1, 0, 60}, {"複本分擔讀", readPost, 1, 2, 180}, {"複本不分擔寫", writeComment, 1, 2, 60},
		{"分片分擔寫", writeComment, 4, 0, 240}, {"熱點分片無效", hot, 4, 0, 60}, {"熱點靠複本", hot, 4, 2, 180},
	} {
		if got := capOf(c.p, c.shards, c.replicas); !near(got, c.want) {
			t.Errorf("%s: want %v, got %v", c.name, c.want, got)
		}
	}
}

func TestDBCrashFailsOverOnlyWithReplica(t *testing.T) {
	at := func(shards, replicas int, secs float64) (drop float64) {
		l := faultLevel(20, FaultDBCrash)
		s, _ := New(l, dbOnly(component.Metadata{"size": "L", "shards": shards, "replicas": replicas}))
		return step(s, secs).Profiles[readPost.ID].DropRPS
	}
	if d := at(1, 0, 20); !near(d, 20) {
		t.Errorf("no replica: everything fails, got %v", d)
	}
	if d := at(4, 0, 20); !near(d, 5) {
		t.Errorf("4 shards: a quarter fails, got %v", d)
	}
	if a, b := at(1, 1, 12), at(1, 1, 20); !near(a, 20) || b != 0 {
		t.Errorf("replica takes over after %vs: want 20 then 0, got %v %v", FailoverSec, a, b)
	}
}

func TestReplicaLagAndCost(t *testing.T) {
	run := func(rps float64) *TickResult {
		s, _ := New(trafficLevel(Traffic{readPost, rps}), dbOnly(component.Metadata{"size": "M", "replicas": 1, "shards": 2}))
		return step(s, 1)
	}
	idle, busy := run(20), run(238)
	stale := func(r *TickResult) float64 { p := r.Profiles[readPost.ID]; return p.StaleRPS / p.DoneRPS }
	if stale(idle) > 0.02 || stale(busy) < 0.2 {
		t.Fatalf("replicas fall behind under load, got %.3f %.3f", stale(idle), stale(busy))
	}
	if !near(idle.CostPerSec, 0.32) { // M $0.08 × 2 片 × 2 份
		t.Fatalf("pay for every copy, got %v", idle.CostPerSec)
	}
}

func TestNewReplicaNeedsSyncReshardNeedsDowntime(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 10}), dbOnly(component.Metadata{"size": "M"}))
	step(s, 1)
	s.SetDesign(dbOnly(component.Metadata{"size": "M", "replicas": 1}))
	if r := step(s, 1); !near(nodeStat(r, "db").Capacity, 60) {
		t.Fatalf("syncing replica does not serve yet, got %v", nodeStat(r, "db").Capacity)
	}
	if r := step(s, BootSec); !near(nodeStat(r, "db").Capacity, 120) {
		t.Fatalf("synced replica serves reads, got %v", nodeStat(r, "db").Capacity)
	}
	s.SetDesign(dbOnly(component.Metadata{"size": "M", "replicas": 1, "shards": 2}))
	if r := step(s, 1); nodeStat(r, "db").Capacity != 0 {
		t.Fatal("resharding moves data, db should be down")
	}
}

// app 建出：入口 →（CDN →）LB → 伺服器 → 快取 → 資料庫，加上 伺服器 → 佇列 → Worker → 目的地
type app struct {
	n                  int
	db                 string
	shards, replicas   int
	cacheReps          int
	workers, priority  int // workers = 一般 Worker 組數；priority = 驗證碼專用 Worker 組數（另一條佇列）
	cdn, storage, sync bool
	jobTo              string // Worker 做完送去哪：c / o / 空 = 在 Worker 完成
	ext                int    // 外部服務數量；兩個時驗證碼佇列獨用一個
	dedupe, gate       bool   // Worker 先查快取有沒有做過；入口有限流閘道
	dbStock            bool   // 寫入直接進資料庫，庫存不在快取扣
}

func (a app) build() *design.Design {
	d := site{n: a.n, db: a.db, ttl: "mid", purge: !a.dbStock, cdn: a.cdn, storage: a.storage}.build()
	add := func(id string, t component.Type, props component.Metadata) {
		d.Components = append(d.Components, comp(id, t, props))
	}
	link := func(x, y, tt string) { d.Connections = append(d.Connections, conn(x, y, tt)) }
	for i, c := range d.Components {
		if c.ID == "db" {
			d.Components[i].Properties = component.Metadata{"size": a.db, "shards": max(1, a.shards), "replicas": a.replicas}
		}
		if c.ID == "c" {
			d.Components[i].Properties = component.Metadata{"ttl": "mid", "replicas": a.cacheReps}
		}
		if c.Type == component.WebServer && a.storage {
			link(c.ID, "o", "")
		}
	}
	for i := range a.ext {
		add(fmt.Sprintf("x%d", i+1), component.ExternalAPI, nil)
	}
	if a.gate {
		add("g", component.APIGateway, nil)
		d.Connections[0] = conn("u", "g", "")
		link("g", "lb", "")
	}
	if a.sync {
		for i := range a.n * min(1, a.ext) {
			link(fmt.Sprintf("s%d", i+1), "x1", "")
		}
		return d
	}
	queue := func(q, label string, workers int) {
		add(q, component.MessageQueue, nil)
		for i := range a.n {
			link(fmt.Sprintf("s%d", i+1), q, label)
		}
		for i := range workers {
			w := fmt.Sprintf("%sw%d", q, i+1)
			add(w, component.Worker, component.Metadata{"size": "L"})
			link(q, w, "")
			if a.ext == 2 && q == "q2" {
				link(w, "x2", "")
			} else if a.ext > 0 {
				link(w, "x1", "")
			}
			if a.dedupe {
				link(w, "c", "")
			}
			if a.jobTo != "" {
				link(w, a.jobTo, "")
			}
		}
	}
	if a.priority > 0 {
		queue("q1", "/send/otp", a.priority)
		queue("q2", "/send/promo", a.workers)
	} else {
		queue("q", "", a.workers)
	}
	return d
}

func TestQueueBuffersBurstAndWorkersDrainIt(t *testing.T) {
	l := trafficLevel(Traffic{askOTP, 150})
	s, _ := New(l, app{n: 2, db: "XL", workers: 1}.build()) // Worker 每秒 100，進來 150
	r := step(s, 10)
	if b := nodeStat(r, "q").Backlog; b < 480 || b > 520 || r.Profiles[sendOTP.ID].DropRPS != 0 {
		t.Fatalf("want ~500 waiting, nothing lost, got %v", b)
	}
	if w := r.Profiles[sendOTP.ID].WaitMS; w < 4700 || w > 5300 {
		t.Fatalf("500 waiting / 100 per sec = 5s, got %vms", w)
	}
	if lat := r.Profiles[askOTP.ID].AvgLatencyMS; lat > 200 {
		t.Fatalf("caller should not wait for the job, got %vms", lat)
	}
}

func TestWithoutQueueServerDoesTheJobAndCallerWaits(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{askOTP, 10}), app{n: 2, db: "XL", sync: true}.build())
	r := step(s, 1)
	if lat := r.Profiles[askOTP.ID].AvgLatencyMS; lat < askOTP.SyncMS {
		t.Fatalf("caller waits for the job, got %vms", lat)
	}
	if c := nodeStat(r, "s1").Capacity; !near(c, 50) { // 自己 1 + 工作 1
		t.Fatalf("server does double work, got capacity %v", c)
	}
}

func TestQueueWithoutWorkerViolatesRule(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{askOTP, 10}), app{n: 1, db: "XL"}.build())
	if ok, _ := JobWithin("x", "x", sendOTP.ID, 5).Check(step(s, 1)); ok {
		t.Fatal("jobs nobody works on must count as late")
	}
}

func TestFailedJobsGoBackToQueue(t *testing.T) {
	job := Profile{ID: "job", Path: "/j", Write: true, Async: true}
	p := Profile{ID: "p", Path: "/p", Write: true, Job: &job, Fan: 1}
	l := trafficLevel(Traffic{p, 20})
	l.Events = append(l.Events, Event{AtSec: 5, Fault: &Fault{Kind: FaultDBCrash, DurationSec: 10}})
	a := app{n: 1, db: "XL", workers: 1, jobTo: "db"}
	s, _ := New(l, a.build())
	var offered, done, lost float64
	for range 400 {
		r := s.Tick(0.1)
		ps := r.Profiles["job"]
		offered, done, lost = offered+ps.OfferedRPS*0.1, done+ps.DoneRPS*0.1, lost+ps.DropRPS*0.1
	}
	if lost != 0 || offered-done > 5 {
		t.Fatalf("every job should eventually finish, offered=%.0f done=%.0f lost=%.0f", offered, done, lost)
	}
}

func TestWorkerCrashKeepsJobsInQueue(t *testing.T) {
	l := trafficLevel(Traffic{askOTP, 50})
	l.Events = append(l.Events, Event{AtSec: 5, Fault: &Fault{Kind: FaultWorker, DurationSec: 10}})
	s, _ := New(l, app{n: 1, db: "XL", workers: 1}.build())
	if r := step(s, 12); nodeStat(r, "q").Backlog < 300 || r.Profiles[sendOTP.ID].DropRPS != 0 {
		t.Fatalf("jobs should wait, got backlog %v", nodeStat(r, "q").Backlog)
	}
	if r := step(s, 25); nodeStat(r, "q").Backlog > 1 {
		t.Fatalf("backlog should drain, got %v", nodeStat(r, "q").Backlog)
	}
}

func TestPrecomputedFeedMakesReadsLight(t *testing.T) {
	load := func(a app) float64 {
		s, _ := New(trafficLevel(Traffic{readFeed, 100}, Traffic{newPost, 2}), a.build())
		r := step(s, 1)
		return nodeStat(r, "db").InRPS / nodeStat(r, "db").Capacity
	}
	if pull, push := load(app{n: 2, db: "XL", sync: true}), load(app{n: 2, db: "XL", workers: 1, jobTo: "c"}); pull < push*3 {
		t.Fatalf("assembling feeds on read should load the db much more, got pull %.2f push %.2f", pull, push)
	}
}

func TestAsyncClassicsAcrossSeeds(t *testing.T) {
	t.Parallel()
	const seeds = 24
	type variant struct {
		name  string
		d     *design.Design
		plan  map[float64]*design.Design
		check func(won, three int) bool
	}
	always := func(won, three int) bool { return won == seeds && three == 0 }
	never := func(won, _ int) bool { return won == 0 }
	mostly3 := func(_, three int) bool { return three >= seeds*8/10 }
	feed := app{n: 8, db: "XL", replicas: 1, cacheReps: 1, workers: 5, jobTo: "c"}
	yt := app{n: 5, db: "L", cacheReps: 1, workers: 4, cdn: true, storage: true, jobTo: "o"}
	ntf := app{n: 6, db: "L", replicas: 1, workers: 3, priority: 2, ext: 2, dedupe: true}
	sale := app{n: 7, db: "XL", replicas: 1, cacheReps: 1, workers: 2, ext: 1, dedupe: true, gate: true}
	with := func(a app, f func(*app)) *design.Design { f(&a); return a.build() }
	cases := map[string][]variant{
		"feed": {
			{"放滿", feed.build(), nil, always},
			{"資料庫沒有複本", with(feed, func(a *app) { a.replicas = 0 }), nil, never},
			{"佇列沒有 Worker", with(feed, func(a *app) { a.workers = 0 }), nil, never},
			{"讀取時現組", with(feed, func(a *app) { a.sync = true; a.replicas = 2 }), nil, func(won, _ int) bool { return won > 0 }},
			{"跟著流量", app{n: 3, db: "L", replicas: 1, workers: 1, jobTo: "c"}.build(), map[float64]*design.Design{
				50: app{n: 4, db: "L", replicas: 1, workers: 1, jobTo: "c"}.build(), 150: app{n: 5, db: "L", replicas: 1, workers: 2, jobTo: "c"}.build(),
				230: app{n: 7, db: "L", replicas: 1, cacheReps: 1, workers: 4, jobTo: "c"}.build(),
				330: app{n: 8, db: "L", replicas: 1, cacheReps: 1, workers: 5, jobTo: "c"}.build()}, mostly3},
		},
		"youtube": {
			{"放滿", yt.build(), nil, always},
			{"伺服器自己轉檔", with(yt, func(a *app) { a.sync = true }), nil, never},
			{"只有一組 Worker", with(yt, func(a *app) { a.workers = 1 }), nil, never},
			{"跟著流量", app{n: 2, db: "M", workers: 2, cdn: true, storage: true, jobTo: "o"}.build(), map[float64]*design.Design{
				150: app{n: 3, db: "L", workers: 2, cdn: true, storage: true, jobTo: "o"}.build(), 250: app{n: 4, db: "L", workers: 4, cdn: true, storage: true, jobTo: "o"}.build()}, mostly3},
		},
		"notify": {
			{"放滿", ntf.build(), nil, always},
			{"全擠同一條佇列", with(ntf, func(a *app) { a.priority = 0 }), nil, never},
			{"伺服器自己寄", with(ntf, func(a *app) { a.sync = true }), nil, never},
			{"資料庫沒有複本", with(ntf, func(a *app) { a.replicas = 0 }), nil, never},
			{"跟著流量", app{n: 3, db: "M", replicas: 1, workers: 1, priority: 2, ext: 2, dedupe: true}.build(), map[float64]*design.Design{
				140: app{n: 4, db: "L", replicas: 1, workers: 2, priority: 2, ext: 2, dedupe: true}.build(), 250: app{n: 4, db: "L", replicas: 1, workers: 3, priority: 2, ext: 2, dedupe: true}.build(), 390: app{n: 5, db: "L", replicas: 1, workers: 2, priority: 2, ext: 2, dedupe: true}.build()}, mostly3},
			{"沒記錄寄過哪些", with(ntf, func(a *app) { a.dedupe = false }), nil, never},
		},
		"sale": {
			{"放滿", sale.build(), nil, always},
			{"沒有限流", with(sale, func(a *app) { a.gate = false }), nil, never},
			{"沒記錄扣過哪些款", with(sale, func(a *app) { a.dedupe = false }), nil, never},
			{"伺服器自己扣款", with(sale, func(a *app) { a.sync = true }), nil, never},
			{"快取沒有複本", with(sale, func(a *app) { a.cacheReps = 0 }), nil, never},
			{"庫存只在資料庫扣", with(sale, func(a *app) { a.dbStock = true }), nil, func(won, _ int) bool { return won > 0 }},
			{"跟著流量", with(sale, func(a *app) { a.n = 2; a.db = "M"; a.workers = 1 }), map[float64]*design.Design{
				120: with(sale, func(a *app) { a.n = 5; a.workers = 1 }), 245: with(sale, func(a *app) { a.n = 4; a.db = "L"; a.workers = 1 }), 300: with(sale, func(a *app) { a.n = 7; a.workers = 1 }), 425: with(sale, func(a *app) { a.n = 4; a.db = "L"; a.workers = 1 })}, mostly3},
		},
	}
	for id, vs := range cases {
		for _, v := range vs {
			t.Run(id+"/"+v.name, func(t *testing.T) {
				t.Parallel()
				var won, three atomic.Int32
				var why atomic.Value
				var spent atomic.Int64
				t.Cleanup(func() {
					t.Logf("%s/%s: won %d three %d of %d, $%d, %v", id, v.name, won.Load(), three.Load(), seeds, spent.Load(), why.Load())
					if !v.check(int(won.Load()), int(three.Load())) {
						t.Errorf("%s/%s: unexpected result", id, v.name)
					}
				})
				for seed := range int64(seeds) {
					t.Run(fmt.Sprint(seed), func(t *testing.T) {
						t.Parallel()
						l, _ := LevelByID(id)
						l.Randomize(seed)
						r := finish(t, l, v.d, v.plan)
						if r.Status == "won" {
							won.Add(1)
							spent.Store(int64(r.Spent))
							if r.OverallSat < 0.98 {
								t.Logf("%s sat %.3f", v.name, r.OverallSat)
							}
						} else {
							n := "無"
							for _, e := range l.Events {
								if e.AtSec <= r.T && (e.Fault != nil || e.Meteor != nil) {
									n = fmt.Sprintf("%.0f:%s", e.AtSec, e.Message)
								}
							}
							why.Store(fmt.Sprintf("seed %d t=%.0f %s｜%s", seed, r.T, r.FailReason, n))
						}
						if r.Stars == 3 {
							three.Add(1)
						}
					})
				}
			})
		}
	}
}

// 小台資料庫多切幾片比一台大的便宜：星級門檻要以這種做法為準，一開始就放滿仍只有兩星
func TestShardedClassicsStillRewardGrowingWithTraffic(t *testing.T) {
	t.Parallel()
	const seeds = 20
	sharded := func(d *design.Design, shards int) *design.Design {
		for i, c := range d.Components {
			if c.Type == component.Database {
				d.Components[i].Properties = component.Metadata{"size": "M", "shards": shards}
			}
		}
		return d
	}
	fleetOf := func(n, shards int) *design.Design {
		return sharded(fleet("M", true, slices.Repeat([]string{"L"}, n)...), shards)
	}
	links := func(n int) *design.Design { return fleetOf(n, 4) } // 用雜湊要多一片，分擔檢查重複
	coded := func(n int) *design.Design {                        // 短碼向發號器領，一次領一批
		d := fleetOf(n, 3)
		d.Components = append(d.Components, comp("id", component.IDGenerator, component.Metadata{"batch": 500}))
		for i := range n {
			d.Connections = append(d.Connections, conn(fmt.Sprintf("s%d", i+1), "id", ""))
		}
		return d
	}
	films := func(n int) *design.Design {
		return sharded(site{n: n, db: "M", ttl: "mid", purge: true, storage: true, cdn: true}.build(), 3)
	}
	for name, v := range map[string]struct {
		start, full *design.Design
		plan        map[float64]*design.Design
	}{
		"tinyurl":     {links(2), links(6), map[float64]*design.Design{50: links(3), 140: links(4), 240: links(6)}},
		"tinyurl 發號器": {coded(2), coded(6), map[float64]*design.Design{50: coded(3), 140: coded(4), 240: coded(6)}},
		"video":       {films(2), films(5), map[float64]*design.Design{50: films(3), 150: films(4), 270: films(5)}},
	} {
		id := strings.Fields(name)[0]
		three, lean, full := 0, 0.0, math.Inf(1)
		for seed := range int64(seeds) {
			play := func(d *design.Design, plan map[float64]*design.Design) *TickResult {
				l, _ := LevelByID(id)
				l.Randomize(seed)
				return finish(t, l, d, plan)
			}
			if r := play(v.start, v.plan); r.Stars == 3 {
				three++
				lean = math.Max(lean, r.Spent)
			} else {
				t.Logf("%s seed %d: %s $%.0f sat %.3f %s", name, seed, r.Status, r.Spent, r.OverallSat, r.FailReason)
			}
			r := play(v.full, nil)
			full = math.Min(full, r.Spent)
			if r.Status != "won" || r.Stars != 2 {
				t.Errorf("%s 放滿應該兩星，got %s %d★ $%.0f %s", name, r.Status, r.Stars, r.Spent, r.FailReason)
			}
		}
		t.Logf("%s: three %d/%d, lean ≤ $%.0f, full ≥ $%.0f", name, three, seeds, lean, full)
		if three < seeds*8/10 {
			t.Errorf("%s 跟著流量擴充通常要能拿三星，got %d/%d", name, three, seeds)
		}
	}
}
