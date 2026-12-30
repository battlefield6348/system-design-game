package sim

import (
	"math"
	"system-design-game/internal/domain/component"
	"system-design-game/internal/domain/design"
)

// 背景工作：一個請求可以帶出很多份工作（推送給每個粉絲、轉成多種畫質）。
// 伺服器有接佇列或 Worker 就交出去；沒有就自己當場做完，請求要一直等。

// maxWaitMS 表示「等不到」（沒有可用的 Worker）
const maxWaitMS = 999_000

func isWorkerSide(t component.Type) bool {
	return t == component.MessageQueue || t == component.Worker
}

// route 依內容從出線中選路：
//
//	工作有佇列／Worker 可去就只去那裡；檔案有物件儲存可去就只去那裡；其餘走一般的線
func (s *Sim) route(from string, p Profile) []design.Connection {
	var jobs, storage, rest []design.Connection
	for _, e := range s.out[from] {
		if !matches(e.TrafficType, p) {
			continue
		}
		switch t := s.comps[e.ToID].Type; {
		case isWorkerSide(t):
			jobs = append(jobs, e)
		case t == component.ObjectStorage:
			if p.Job == nil || s.comps[from].Type == component.WebServer { // 會帶出工作的上傳要先經過伺服器，才有人發派工作
				storage = append(storage, e)
			}
		default:
			rest = append(rest, e)
		}
	}
	switch {
	case p.Async && len(jobs) > 0:
		return jobs
	case p.Static && len(storage) > 0:
		return storage
	}
	return rest
}

// offloads：這個伺服器有沒有把工作 p 交給佇列或 Worker
func (s *Sim) offloads(from string, p Profile) bool {
	for _, e := range s.out[from] {
		if isWorkerSide(s.comps[e.ToID].Type) && matches(e.TrafficType, p) {
			return true
		}
	}
	return false
}

// pushShare：有多少比例的伺服器把工作 p 交出去做（動態牆：先推好的比例，其餘在讀取時現組）
func (s *Sim) pushShare(p Profile) float64 {
	var servers, on float64
	for id, c := range s.comps {
		if c.Type == component.WebServer {
			servers++
			if s.offloads(id, p) {
				on++
			}
		}
	}
	if servers == 0 {
		return 0
	}
	return on / servers
}

// weight 是一個請求在伺服器、Worker 與資料庫上抵幾個一般請求
func (s *Sim) weight(pid string) float64 {
	if w := s.defs[pid].Weight; w > 0 {
		return w
	}
	return 1
}

// serverWork 是伺服器處理一個請求的工作量與額外等待；帶出的工作沒交出去就得自己做
func (s *Sim) serverWork(node, pid string) (work, waitMS float64) {
	work = s.weight(pid)
	p := s.defs[pid]
	if p.Job != nil && !p.JobOptional && !s.offloads(node, *p.Job) {
		return work + p.Fan*s.weight(p.Job.ID), p.SyncMS
	}
	return work, 0
}

// workerCapacity 是一組 Worker 每秒能做幾件 share 這種組合的工作；停機中為 0
func (s *Sim) workerCapacity(id string, share map[string]float64) float64 {
	c := s.comps[id]
	if c.Type != component.Worker || s.down(id) {
		return 0
	}
	sp, _ := specOf(c)
	var work float64
	for pid, f := range share {
		work += f * s.weight(pid)
	}
	if work == 0 {
		work = 1
	}
	return sp.maxQPS / work
}

// pull 是佇列 id 後面各條線能拉走多少工作。
// shortcut: 同一個 Worker 接多個佇列時平均分配，閒置的份額不會讓給別的佇列；要做優先權時再改。
func (s *Sim) pull(id string, share map[string]float64) (byWorker map[string]float64, total float64) {
	byWorker = map[string]float64{}
	for _, e := range s.out[id] {
		queues := 0.0
		for _, x := range s.design.Connections {
			if x.ToID == e.ToID && s.comps[x.FromID].Type == component.MessageQueue {
				queues++
			}
		}
		byWorker[e.ToID] = s.workerCapacity(e.ToID, share) / math.Max(1, queues)
		total += byWorker[e.ToID]
	}
	return byWorker, total
}
