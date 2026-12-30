// 首頁與遊戲畫面共用：載入引擎、最佳星數紀錄
let engine;
// 載入 WASM 引擎並回傳所有關卡；整頁只載一次
export function loadLevels() {
  engine ??= (async () => {
    const go = new window.Go();
    const r = await WebAssembly.instantiateStreaming(fetch('main.wasm'), go.importObject);
    go.run(r.instance);
  })();
  return engine.then(() => JSON.parse(window.goListLevels()));
}

const KEY = 'sdg-best-stars'; // {關卡 ID: 星數}
export function bestStars() {
  try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; } // 紀錄壞掉就當作沒有
}
export function saveStars(id, stars) {
  const best = bestStars();
  if (stars > (best[id] ?? 0)) localStorage.setItem(KEY, JSON.stringify({ ...best, [id]: stars }));
}
