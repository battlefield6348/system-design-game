package sim

import (
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
	"testing"
)

func sized(size string) *design.Design {
	return &design.Design{
		Components:  []component.Component{comp("u", component.TrafficSource, nil), comp("s", component.WebServer, component.Metadata{"size": size})},
		Connections: []design.Connection{conn("u", "s", "")},
	}
}

// playBlog 依時間表換機器大小（秒 → 規格），玩完第 1 關
func playBlog(t *testing.T, start string, plan map[float64]string) *TickResult {
	t.Helper()
	l, _ := LevelByID("blog")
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
	if r = step(s, ResizeSec); r.Nodes[1].Capacity != 100 || !near(r.CostPerSec, 0.15) {
		t.Fatalf("after resize want L (100 qps, $0.15), got cap=%v cost=%v", r.Nodes[1].Capacity, r.CostPerSec)
	}
}

func TestBlogStrategies(t *testing.T) {
	cases := []struct {
		name  string
		start string
		plan  map[float64]string
		want  string
		stars int
	}{
		{"一直用 S", "S", nil, "failed", 0},
		{"一直用 L（撐不住新聞）", "L", nil, "failed", 0},
		{"一直用 XL（滿意但太貴）", "XL", nil, "won", 2},
		{"提早升級，新聞後降回", "S", map[float64]string{55: "M", 115: "L", 171: "XL", 241: "L"}, "won", 3},
		{"流量來了才升級（停機掉滿意度）", "S", map[float64]string{60: "M", 120: "L", 170: "XL", 215: "L"}, "won", 2},
		{"提早升級但不降回（太貴）", "S", map[float64]string{55: "M", 115: "L", 171: "XL"}, "won", 2},
	}
	for _, c := range cases {
		r := playBlog(t, c.start, c.plan)
		t.Logf("%s: %s t=%.0f sat=%.3f spent=$%.1f stars=%d rps=%.1f %s", c.name, r.Status, r.T, r.OverallSat, r.Spent, r.Stars, r.Profiles[readPost.ID].OfferedRPS, r.FailReason)
		if r.Status != c.want || r.Stars != c.stars {
			t.Errorf("%s: want %s/%d★, got %s/%d★", c.name, c.want, c.stars, r.Status, r.Stars)
		}
	}
}
