package sim

import (
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
	"testing"
)

// linkSite：入口 → 伺服器 → 資料庫；batch > 0 時伺服器另外接發號器
func linkSite(batch int) *design.Design {
	d := &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("s", component.WebServer, component.Metadata{"size": "XL"}), comp("db", component.Database, component.Metadata{"size": "XL"})},
		Connections: []design.Connection{conn("u", "s", ""), conn("s", "db", "")},
	}
	if batch > 0 {
		d.Components = append(d.Components, comp("id", component.IDGenerator, component.Metadata{"batch": batch}))
		d.Connections = append(d.Connections, conn("s", "id", ""))
	}
	return d
}

func TestIDGeneratorSparesDatabaseAndOnlyAnswersQueries(t *testing.T) {
	at := func(batch int) *TickResult {
		s, _ := New(trafficLevel(Traffic{createLink, 20}, Traffic{redirect, 20}), linkSite(batch))
		return step(s, 2)
	}
	hash, one, bulk := at(0), at(1), at(500)
	if c := nodeStat(hash, "db").Capacity; !near(c, 240) { // 一半請求抵 1.5 個：300 / 1.25
		t.Errorf("hashing checks the db for duplicates, got capacity %v", c)
	}
	if c := nodeStat(one, "db").Capacity; !near(c, 300) {
		t.Errorf("generator codes need no check, got capacity %v", c)
	}
	if in := nodeStat(one, "id").InRPS; !near(in, 20) {
		t.Errorf("one question per new link and no redirects, got %v", in)
	}
	if in := nodeStat(bulk, "id").InRPS; !near(in, 0.04) {
		t.Errorf("batches ask rarely, got %v", in)
	}
	if ps := one.Profiles[createLink.ID]; !near(ps.DoneRPS, 20) || ps.DropRPS != 0 {
		t.Errorf("asking must not duplicate or lose the request, got %+v", ps)
	}
	if a, b := one.Profiles[createLink.ID].AvgLatencyMS, bulk.Profiles[createLink.ID].AvgLatencyMS; a <= b {
		t.Errorf("caller waits for each answer: %v vs %v", a, b)
	}
}

func TestIDGeneratorCrash(t *testing.T) {
	drop := func(batch int, secs float64) float64 {
		l := trafficLevel(Traffic{createLink, 20})
		l.Events = append(l.Events, Event{AtSec: 5, Fault: &Fault{Kind: FaultIDGen, DurationSec: 40}})
		s, _ := New(l, linkSite(batch))
		return step(s, secs).Profiles[createLink.ID].DropRPS
	}
	if d := drop(1, 15); !near(d, 20) {
		t.Errorf("no generator, no links, got %v", d)
	}
	if d := drop(500, 20); d != 0 { // 500 個號碼，每秒用 20 個 = 撐 25 秒
		t.Errorf("batch should carry through, got %v", d)
	}
	if d := drop(500, 35); !near(d, 20) {
		t.Errorf("batch runs out, got %v", d)
	}
	if d := drop(1, 47); d != 0 {
		t.Errorf("should recover, got %v", d)
	}
}

func TestGatewayBlocksBotsNotBuyers(t *testing.T) {
	d := linkSite(0)
	d.Components = append(d.Components, comp("g", component.APIGateway, nil))
	d.Connections[0] = conn("u", "g", "")
	d.Connections = append(d.Connections, conn("g", "s", ""))
	s, _ := New(trafficLevel(Traffic{buy, 10}, Traffic{botBuy, 100}), d)
	r := step(s, 1)
	if in := nodeStat(r, "s").InRPS; !near(in, 20) {
		t.Fatalf("10 buyers + 10%% of 100 bots, got %v", in)
	}
	if r.Profiles[buy.ID].DropRPS != 0 || !near(r.Satisfaction, 1) {
		t.Fatalf("blocked bots are not unhappy users: %+v sat %v", r.Profiles[buy.ID], r.Satisfaction)
	}
}

func TestSlowProviderCausesDuplicatesUnlessRecorded(t *testing.T) {
	play := func(dedupe bool) (dup, lost, missing float64) {
		l := trafficLevel(Traffic{askOTP, 20})
		l.Events = append(l.Events, Event{AtSec: 5, Fault: &Fault{Kind: FaultExtSlow, DurationSec: 20}})
		s, _ := New(l, app{n: 1, db: "XL", workers: 1, ext: 1, dedupe: dedupe}.build())
		for range 500 {
			ps := s.Tick(0.1).Profiles[sendOTP.ID]
			dup, lost, missing = dup+ps.DupRPS*0.1, lost+ps.DropRPS*0.1, missing+(ps.OfferedRPS-ps.DoneRPS)*0.1
		}
		return
	}
	if dup, lost, missing := play(false); dup < 100 || lost != 0 || missing > 5 {
		t.Errorf("retries send twice but nothing is lost, got dup %.0f lost %.0f missing %.0f", dup, lost, missing)
	}
	if dup, lost, missing := play(true); dup != 0 || lost != 0 || missing > 5 {
		t.Errorf("recorded sends are not repeated, got dup %.0f lost %.0f missing %.0f", dup, lost, missing)
	}
}

func TestStockInCacheIsLostOnFlushWithoutReplica(t *testing.T) {
	drop := func(replicas int) float64 {
		l := trafficLevel(Traffic{buy, 20})
		l.Events = append(l.Events, Event{AtSec: 5, Fault: &Fault{Kind: FaultCacheFlush, DurationSec: 20}})
		s, _ := New(l, app{n: 1, db: "XL", cacheReps: replicas, workers: 1, ext: 1}.build())
		return step(s, 15).Profiles[buy.ID].DropRPS
	}
	if a, b := drop(0), drop(1); !near(a, 20) || b != 0 {
		t.Fatalf("want 20 lost without replica, 0 with, got %v %v", a, b)
	}
}
