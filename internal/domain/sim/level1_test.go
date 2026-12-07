package sim

import (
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

// 第 1 章每關的代表玩法：星數門檻要讓「想清楚的玩法」三星、偷懶或太晚反應的少一顆
func TestChapter1Strategies(t *testing.T) {
	cases := []struct {
		level, name, start string
		plan               map[float64]string
		want               string
		stars              int
	}{
		{"1-1", "最小規格", "S/S", nil, "won", 3},
		{"1-1", "買太大", "M/M", nil, "won", 2},
		{"1-2", "不升級", "S/S", nil, "failed", 0},
		{"1-2", "每波都剛好升一級", "S/S", map[float64]string{35: "M/S", 95: "M/M", 155: "L/M"}, "won", 3},
		{"1-2", "資料庫一開始就買 M（太貴）", "S/M", map[float64]string{35: "M/M", 95: "L/M"}, "won", 2},
		{"1-2", "一次升到 L（太貴）", "S/M", map[float64]string{35: "L/M"}, "won", 2},
		{"1-3", "只升伺服器（找錯瓶頸）", "M/S", map[float64]string{35: "L/S"}, "failed", 0},
		{"1-3", "先升資料庫、再升伺服器", "M/S", map[float64]string{35: "M/M", 155: "L/M"}, "won", 3},
		{"1-3", "兩邊都升（資料庫不必升）", "M/S", map[float64]string{35: "M/M", 155: "L/L"}, "won", 2},
		{"1-4", "兩次都尖峰前升、過後降", "M/M", map[float64]string{35: "L/M", 135: "M/M", 165: "L/M", 265: "M/M"}, "won", 3},
		{"1-4", "升了不降", "M/M", map[float64]string{35: "L/M"}, "won", 2},
		{"1-5", "兩次都剛好夠用、過後降回", "M/M", map[float64]string{60: "L/L", 112: "M/M", 200: "L/L", 252: "M/M"}, "won", 3},
		{"1-5", "升了不降", "M/M", map[float64]string{60: "L/L"}, "won", 2},
		{"1-5", "買太大", "M/M", map[float64]string{60: "XL/L", 112: "M/M", 200: "XL/L", 252: "M/M"}, "won", 2},
		{"1-6", "一路跟著流量升降", "S/S", map[float64]string{40: "M/M", 100: "L/M", 150: "XL/XL", 210: "L/L"}, "won", 3},
		{"1-6", "資料庫沒跟上新聞", "S/S", map[float64]string{40: "M/M", 100: "L/M", 145: "XL/L", 210: "L/L"}, "failed", 0},
		{"1-6", "全程 XL", "XL/XL", nil, "won", 2},
	}
	for _, c := range cases {
		r := play(t, c.level, c.start, c.plan)
		t.Logf("%s %s: %s t=%.0f sat=%.3f spent=$%.1f %d★ %s", c.level, c.name, r.Status, r.T, r.OverallSat, r.Spent, r.Stars, r.FailReason)
		if r.Status != c.want || r.Stars != c.stars {
			t.Errorf("%s %s: want %s/%d★, got %s/%d★", c.level, c.name, c.want, c.stars, r.Status, r.Stars)
		}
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
