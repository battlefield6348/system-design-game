package sim

import (
	"fmt"
	"math"
	"math/rand"
	"os"
	"runtime/debug"
	"sync/atomic"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
	"testing"
)

// 每個 tick 都配置大量短命物件，預設的 GC 門檻會佔掉大半測試時間
func TestMain(m *testing.M) {
	debug.SetGCPercent(4000)
	os.Exit(m.Run())
}

// site 建出完整架構：入口 →（CDN →）LB → n 台 L 伺服器 → 快取 → 資料庫；圖片與影片走物件儲存。
// purge = 更新文章的請求也經過快取
type site struct {
	n            int
	db, ttl      string
	cdn, storage bool
	purge        bool
}

func (o site) build() *design.Design {
	d := fleet(o.db, false)
	add := func(id string, t component.Type, props component.Metadata) {
		d.Components = append(d.Components, comp(id, t, props))
	}
	link := func(a, b, tt string) { d.Connections = append(d.Connections, conn(a, b, tt)) }
	if o.storage {
		add("o", component.ObjectStorage, nil)
		link("lb", "o", "")
	}
	if o.cdn {
		add("cdn", component.CDN, nil)
		d.Connections[0] = conn("u", "cdn", "")
		link("cdn", "lb", "")
		if o.storage {
			link("cdn", "o", "")
		}
	}
	if o.ttl != "" {
		add("c", component.Cache, component.Metadata{"ttl": o.ttl})
		link("c", "db", "")
	}
	for i := range o.n {
		id := fmt.Sprintf("s%d", i+1)
		add(id, component.WebServer, component.Metadata{"size": "L"})
		link("lb", id, "")
		switch {
		case o.ttl == "":
			link(id, "db", "")
		case o.purge:
			link(id, "c", "")
		default:
			link(id, "c", "read")
			link(id, "db", "write")
		}
	}
	return d
}

func TestStaleContentDependsOnTTLAndPurge(t *testing.T) {
	stale := func(o site) (pct, hit float64) {
		s, _ := New(trafficLevel(Traffic{readPost, 100}, Traffic{editPost, 0.5}), o.build())
		r := step(s, 1)
		p := r.Profiles[readPost.ID]
		return p.StaleRPS / p.DoneRPS, p.DoneAt[component.Cache] / p.DoneRPS
	}
	short, shortHit := stale(site{n: 2, db: "XL", ttl: "short"})
	mid, midHit := stale(site{n: 2, db: "XL", ttl: "mid"})
	long, longHit := stale(site{n: 2, db: "XL", ttl: "long"})
	if !(short < mid && mid < long && shortHit < midHit && midHit < longHit) || short > 0.15 || mid < 0.15 {
		t.Fatalf("longer ttl: more hits, more stale. stale=%.2f/%.2f/%.2f hit=%.2f/%.2f/%.2f", short, mid, long, shortHit, midHit, longHit)
	}
	if st, hit := stale(site{n: 2, db: "XL", ttl: "long", purge: true}); st != 0 || hit >= longHit {
		t.Fatalf("purge on update: no stale content but fewer hits, got stale=%.2f hit=%.2f", st, hit)
	}
}

func TestStaticGoesToStorageOnly(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readPost, 10}, Traffic{readImage, 10}), site{n: 1, db: "M", storage: true}.build())
	r := step(s, 1)
	if img, post := r.Profiles[readImage.ID], r.Profiles[readPost.ID]; !near(img.DoneAt[component.ObjectStorage], 10) || !near(post.DoneAt[component.Database], 10) {
		t.Fatalf("images to storage, posts to db: got %v %v", img.DoneAt, post.DoneAt)
	}
}

func TestImagesAreHeavyOnServersAndDatabase(t *testing.T) {
	s, _ := New(trafficLevel(Traffic{readImage, 5}), sized("M"))
	if r := step(s, 1); !near(nodeStat(r, "s").Capacity, 10) || !near(nodeStat(r, "db").Capacity, 15) {
		t.Fatalf("weight 4 should quarter capacity, got %v %v", nodeStat(r, "s").Capacity, nodeStat(r, "db").Capacity)
	}
}

func TestCDNSavesDistanceAndFailsBackToOrigin(t *testing.T) {
	l := trafficLevel(Traffic{farImage, 20}, Traffic{farPost, 20})
	l.Events = append(l.Events, Event{AtSec: 5, Fault: &Fault{Kind: FaultCDNDown, DurationSec: 10}})
	s, _ := New(l, site{n: 1, db: "M", cdn: true, storage: true}.build())
	r := step(s, 2)
	if img, post := r.Profiles[farImage.ID], r.Profiles[farPost.ID]; img.AvgLatencyMS > 50 || post.AvgLatencyMS < farMS {
		t.Fatalf("CDN only helps static files, got image %.0fms post %.0fms", img.AvgLatencyMS, post.AvgLatencyMS)
	}
	if r = step(s, 5); !near(nodeStat(r, "o").InRPS, 20) || r.Profiles[farImage.ID].AvgLatencyMS < farMS {
		t.Fatalf("CDN down: everything goes to origin, got %v rps", nodeStat(r, "o").InRPS)
	}
	if r = step(s, 10); !near(nodeStat(r, "o").InRPS, 2) {
		t.Fatalf("CDN back: want 10%% misses, got %v", nodeStat(r, "o").InRPS)
	}
}

func TestChapter3Strategies(t *testing.T) {
	good := map[float64]*design.Design{
		80:  site{n: 4, db: "L", ttl: "mid", purge: true}.build(),
		150: site{n: 5, db: "L", ttl: "long", purge: true}.build(),
		445: site{n: 4, db: "XL", ttl: "long", purge: true}.build(),
		670: site{n: 4, db: "XL", ttl: "long", purge: true, storage: true}.build(),
		870: site{n: 5, db: "XL", ttl: "long", purge: true, storage: true, cdn: true}.build(),
		985: site{n: 7, db: "XL", ttl: "long", purge: true, storage: true, cdn: true}.build(),
	}
	full := site{n: 8, db: "XL", ttl: "long", purge: true, storage: true, cdn: true}
	change := func(f func(*site)) *design.Design { o := full; f(&o); return o.build() }
	cases := []struct {
		name  string
		start *design.Design
		plan  map[float64]*design.Design
		want  string
		stars int
	}{
		{"沒有快取", change(func(o *site) { o.ttl = "" }), nil, "failed", 0},
		{"保存太久又不清除", change(func(o *site) { o.purge = false }), nil, "failed", 0},
		{"資料庫沒留餘裕", change(func(o *site) { o.db = "L" }), nil, "failed", 0},
		{"圖片放資料庫", change(func(o *site) { o.storage, o.cdn = false, false }), nil, "failed", 0},
		{"沒有 CDN", change(func(o *site) { o.cdn = false }), nil, "failed", 0},
		{"短保存時間、不清除", change(func(o *site) { o.ttl, o.purge = "short", false }), nil, "won", 2},
		{"跟著需求調整", site{n: 3, db: "L", ttl: "mid", purge: true}.build(), good, "won", 3},
		{"一開始就全放滿", full.build(), nil, "won", 2},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			l, _ := LevelByID("3")
			r := finish(t, l, c.start, c.plan)
			t.Logf("%s t=%.0f sat=%.4f spent=$%.0f %d★ %s", r.Status, r.T, r.OverallSat, r.Spent, r.Stars, r.FailReason)
			if r.Status != c.want || r.Stars != c.stars {
				t.Errorf("want %s/%d★, got %s/%d★", c.want, c.stars, r.Status, r.Stars)
			}
		})
	}
}

func TestVideoAcrossSeeds(t *testing.T) {
	const seeds = 60
	t.Parallel()
	full := site{n: 5, db: "XL", ttl: "mid", purge: true, storage: true, cdn: true}
	noCDN, noStorage := full, full
	noCDN.cdn, noStorage.storage = false, false
	lean := map[float64]*design.Design{
		50:  site{n: 3, db: "L", ttl: "mid", purge: true, storage: true, cdn: true}.build(),
		150: site{n: 4, db: "XL", ttl: "mid", purge: true, storage: true, cdn: true}.build(),
		270: full.build(),
	}
	var three, noCDNFail atomic.Int32
	t.Run("seeds", func(t *testing.T) {
		for seed := range int64(seeds) {
			t.Run(fmt.Sprint(seed), func(t *testing.T) {
				t.Parallel()
				play := func(d *design.Design, plan map[float64]*design.Design) *TickResult {
					l, _ := LevelByID("video")
					l.Randomize(seed)
					return finish(t, l, d, plan)
				}
				if r := play(full.build(), nil); r.Status != "won" || r.Stars != 2 {
					t.Errorf("放滿應過關但太貴，got %s %d★ $%.0f t=%.0f %s", r.Status, r.Stars, r.Spent, r.T, r.FailReason)
				}
				if r := play(noStorage.build(), nil); r.Status != "failed" {
					t.Errorf("沒有物件儲存應該失敗")
				}
				if r := play(noCDN.build(), nil); r.Status == "failed" {
					noCDNFail.Add(1)
				}
				r := play(site{n: 2, db: "L", ttl: "mid", purge: true, storage: true, cdn: true}.build(), lean)
				if r.Stars == 3 {
					three.Add(1)
				} else if seed < 5 {
					t.Logf("lean: %s %d★ $%.0f sat %.3f t=%.0f %s", r.Status, r.Stars, r.Spent, r.OverallSat, r.T, r.FailReason)
				}
			})
		}
	})
	l, _ := LevelByID("video")
	l.Randomize(1)
	r := finish(t, l, full.build(), nil)
	t.Logf("three=%d noCDNfail=%d of %d; full $%.0f", three.Load(), noCDNFail.Load(), seeds, r.Spent)
	if three.Load() < seeds*8/10 {
		t.Errorf("跟著流量擴充通常要能拿三星，got %d/%d", three.Load(), seeds)
	}
	if noCDNFail.Load() < seeds/3 {
		t.Errorf("沒有 CDN 遇到後期暴增應該常常失敗，got %d/%d", noCDNFail.Load(), seeds)
	}
}

// 每一題的隨機事件：彼此不重疊，都在結束前發生完
func TestIncidentsLeaveRecoveryTime(t *testing.T) {
	for _, l := range Levels() {
		if l.random == nil {
			continue
		}
		for seed := range int64(200) {
			end := math.Inf(-1)
			for _, e := range l.random(rand.New(rand.NewSource(seed))) {
				if e.AtSec-end < 35 {
					t.Fatalf("%s seed %d: only %.0fs between incidents", l.ID, seed, e.AtSec-end)
				}
				if e.Meteor != nil {
					end = e.AtSec + e.Meteor.DurationSec
				} else {
					end = e.AtSec + e.Fault.DurationSec
				}
			}
			if end > l.DurationSec {
				t.Fatalf("%s seed %d: incident ends at %.0f after level end", l.ID, seed, end)
			}
		}
	}
}
