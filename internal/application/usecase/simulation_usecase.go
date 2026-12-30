package usecase

import (
	"errors"
	"system-design-game/internal/domain/design"
	"system-design-game/internal/domain/sim"
)

// SimulationUseCase 管理一場進行中的 v2 關卡（一次只玩一關）
type SimulationUseCase struct {
	current *sim.Sim
}

func NewSimulationUseCase() *SimulationUseCase { return &SimulationUseCase{} }

// ListLevels 列出所有關卡
func (uc *SimulationUseCase) ListLevels() []*sim.Level { return sim.Levels() }

// Start 以指定架構開始關卡；seed 決定這一場的隨機事件
func (uc *SimulationUseCase) Start(levelID string, d *design.Design, seed int64) error {
	l, err := sim.LevelByID(levelID)
	if err != nil {
		return err
	}
	l.Randomize(seed)
	s, err := sim.New(l, d)
	if err != nil {
		return err
	}
	uc.current = s
	return nil
}

var errNotStarted = errors.New("關卡尚未開始")

// SetDesign 玩家修改架構
func (uc *SimulationUseCase) SetDesign(d *design.Design) error {
	if uc.current == nil {
		return errNotStarted
	}
	return uc.current.SetDesign(d)
}

// Tick 推進 dt 秒
func (uc *SimulationUseCase) Tick(dt float64) (*sim.TickResult, error) {
	if uc.current == nil {
		return nil, errNotStarted
	}
	return uc.current.Tick(dt), nil
}

// Restore 回到最近的存檔點
func (uc *SimulationUseCase) Restore() error {
	if uc.current == nil {
		return errNotStarted
	}
	return uc.current.Restore()
}

// BuyCode 花錢升級某類請求的程式碼（請更高級的工程師）
func (uc *SimulationUseCase) BuyCode(profile string, tier sim.Tier) error {
	if uc.current == nil {
		return errNotStarted
	}
	return uc.current.BuyCode(profile, tier)
}

// Deploy 把最新程式碼部署到伺服器節點的指定機器
func (uc *SimulationUseCase) Deploy(node string, idx []int) error {
	if uc.current == nil {
		return errNotStarted
	}
	return uc.current.Deploy(node, idx)
}
