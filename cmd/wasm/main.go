//go:build js && wasm

package main

import (
	"encoding/json"
	"fmt"
	"syscall/js"
	"system-design-game/internal/application/usecase"
	"system-design-game/internal/domain/design"
	"system-design-game/internal/domain/engine"
	"system-design-game/internal/domain/sim"
	"system-design-game/internal/infrastructure/persistence"
)

var (
	designUC   *usecase.DesignUseCase
	scenarioUC *usecase.ScenarioUseCase
	evalUC     *usecase.EvaluationUseCase
	simUC      = usecase.NewSimulationUseCase()
)

func main() {
	// 基礎設施層
	designRepo := persistence.NewInMemDesignRepository()
	scenarioRepo := persistence.NewInMemScenarioRepository()

	// 領域層
	evalEngine := engine.NewSimpleEngine(designRepo, scenarioRepo)

	// 應用層
	designUC = usecase.NewDesignUseCase(designRepo)
	scenarioUC = usecase.NewScenarioUseCase(scenarioRepo)
	evalUC = usecase.NewEvaluationUseCase(evalEngine)

	// 暴露函數給 JavaScript
	js.Global().Set("goEvaluate", js.FuncOf(evaluate))
	js.Global().Set("goSaveDesign", js.FuncOf(saveDesign))
	js.Global().Set("goListScenarios", js.FuncOf(listScenarios))

	// v2 引擎（見 DESIGN_V2.md）
	js.Global().Set("goListLevels", js.FuncOf(func(js.Value, []js.Value) interface{} {
		b, _ := json.Marshal(simUC.ListLevels())
		return string(b)
	}))
	js.Global().Set("goSimStart", js.FuncOf(simStart))
	js.Global().Set("goSimSetDesign", js.FuncOf(simSetDesign))
	js.Global().Set("goSimTick", js.FuncOf(simTick))
	js.Global().Set("goSimBuyCode", js.FuncOf(simBuyCode))
	js.Global().Set("goSimDeploy", js.FuncOf(simDeploy))
	js.Global().Set("goSimRestore", js.FuncOf(func(js.Value, []js.Value) interface{} { // 回到存檔點 → 錯誤訊息或 null
		if err := simUC.Restore(); err != nil {
			return err.Error()
		}
		return nil
	}))

	fmt.Println("Wasm 模組已載入 (Clean Architecture 模式)")

	// 保持運行
	select {}
}

func evaluate(this js.Value, args []js.Value) interface{} {
	if len(args) < 1 {
		return "需要 Design ID"
	}

	designID := args[0].String()
	elapsed := int64(0)
	if len(args) > 1 {
		elapsed = int64(args[1].Int())
	}

	// 透過 UseCase 進行評估
	res, err := evalUC.Evaluate(designID, elapsed)
	if err != nil {
		fmt.Printf("評估失敗: %v\n", err)
		return err.Error()
	}

	jsonRes, _ := json.Marshal(res)
	return string(jsonRes)
}

func saveDesign(this js.Value, args []js.Value) interface{} {
	if len(args) < 1 {
		return "需要 Design JSON"
	}

	jsonStr := args[0].String()
	var d design.Design
	err := json.Unmarshal([]byte(jsonStr), &d)
	if err != nil {
		return "解析 JSON 失敗: " + err.Error()
	}

	// 透過 UseCase 儲存設計
	err = designUC.SaveDesign(&d)
	if err != nil {
		return "儲存失敗: " + err.Error()
	}

	return nil
}

func listScenarios(this js.Value, args []js.Value) interface{} {
	// 透過 UseCase 取得關卡列表
	scenarios, err := scenarioUC.ListScenarios()
	if err != nil {
		return "取得關卡失敗: " + err.Error()
	}

	jsonRes, _ := json.Marshal(scenarios)
	return string(jsonRes)
}

func parseDesign(args []js.Value, i int) (*design.Design, error) {
	if len(args) <= i {
		return nil, fmt.Errorf("需要 Design JSON")
	}
	var d design.Design
	if err := json.Unmarshal([]byte(args[i].String()), &d); err != nil {
		return nil, fmt.Errorf("解析 JSON 失敗: %w", err)
	}
	return &d, nil
}

// goSimStart(levelID, designJSON, seed) → 錯誤訊息或 null
func simStart(this js.Value, args []js.Value) interface{} {
	if len(args) < 3 {
		return "需要關卡 ID、Design JSON 與隨機種子"
	}
	d, err := parseDesign(args, 1)
	if err == nil {
		err = simUC.Start(args[0].String(), d, int64(args[2].Float()))
	}
	if err != nil {
		return err.Error()
	}
	return nil
}

// goSimSetDesign(designJSON) → 錯誤訊息或 null
func simSetDesign(this js.Value, args []js.Value) interface{} {
	d, err := parseDesign(args, 0)
	if err == nil {
		err = simUC.SetDesign(d)
	}
	if err != nil {
		return err.Error()
	}
	return nil
}

// goSimTick(dtSeconds) → TickResult JSON；失敗時回傳 {"error": "..."}
func simTick(this js.Value, args []js.Value) interface{} {
	dt := 0.0
	if len(args) > 0 {
		dt = args[0].Float()
	}
	res, err := simUC.Tick(dt)
	if err != nil {
		b, _ := json.Marshal(map[string]string{"error": err.Error()})
		return string(b)
	}
	b, _ := json.Marshal(res)
	return string(b)
}

// goSimBuyCode(profileID, tier) → 錯誤訊息或 null；tier = low | mid | high
func simBuyCode(this js.Value, args []js.Value) interface{} {
	if len(args) < 2 {
		return "需要請求類型與等級"
	}
	if err := simUC.BuyCode(args[0].String(), sim.Tier(args[1].String())); err != nil {
		return err.Error()
	}
	return nil
}

// goSimDeploy(nodeID, instanceIndexesJSON) → 錯誤訊息或 null；例如 goSimDeploy("s", "[0,1]")
func simDeploy(this js.Value, args []js.Value) interface{} {
	if len(args) < 2 {
		return "需要節點與機器編號"
	}
	var idx []int
	if err := json.Unmarshal([]byte(args[1].String()), &idx); err != nil {
		return "解析機器編號失敗: " + err.Error()
	}
	if err := simUC.Deploy(args[0].String(), idx); err != nil {
		return err.Error()
	}
	return nil
}
