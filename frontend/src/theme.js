// 視覺主題：奶油底、粉彩立體元件、綠色主要操作。首頁與遊戲畫面共用
export const BG = '#fbf6ee';
export const PANEL = '#f4ede2';
export const CARD = '#fffdf9';
export const INK = '#45435a'; // 線條與文字
export const LINE = '#e9dfd1'; // 邊框、分隔線
export const MUTED = '#6f6b7b';
export const HI = '#3a8260'; // 主要操作
export const STAR = '#eab03f';
export const ACCENT = '#cf4b48'; // 壞事：丟棄、紅燈、失敗
export const OK = '#5bb58a';
export const WARN = '#e0a63a';
export const FONT = 'ui-rounded, "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif';
export const MONO = 'ui-monospace, "JetBrains Mono", "SFMono-Regular", Consolas, monospace';
export const SHADOW = '0 4px 18px rgba(120, 95, 60, 0.14)';

// 每種元件一個形狀＋一種顏色：top = 正面亮色、face = 正面、side = 底部厚度
export const TYPE_COLOR = {
  TRAFFIC_SOURCE: { top: '#94b8fb', face: '#6c98f3', side: '#4a76d6' },
  LOAD_BALANCER: { top: '#c9b2f6', face: '#ab8bea', side: '#8765cb' },
  WEB_SERVER: { top: '#93d6b2', face: '#6cc096', side: '#479a71' },
  CACHE: { top: '#fbd06b', face: '#f2b63c', side: '#cc9122' },
  DATABASE: { top: '#f9c385', face: '#eea355', side: '#cb7f34' },
  CDN: { top: '#aab7f8', face: '#8291ee', side: '#5f6dcc' },
  OBJECT_STORAGE: { top: '#f8b6c3', face: '#ec90a3', side: '#c8687e' },
  MESSAGE_QUEUE: { top: '#8fdcdc', face: '#5cc0c4', side: '#3a979c' },
  WORKER: { top: '#c9dc8e', face: '#a5c25c', side: '#7f9a3b' },
  API_GATEWAY: { top: '#f7b09c', face: '#e98a70', side: '#c4664d' },
  ID_GENERATOR: { top: '#e3b4e8', face: '#cb8bd3', side: '#a566ae' },
  EXTERNAL_API: { top: '#c3cbd6', face: '#9ba7b7', side: '#74808f' },
};
export const DEAD_COLOR = { top: '#9a97a8', face: '#7e7b8f', side: '#5f5c70' }; // 停止服務
export const JAM_COLOR = { top: '#f9aaa5', face: '#ee7a75', side: '#c95450' }; // 塞滿、開始丟棄

export const NODE_W = 170, CY = 74; // 節點寬；圖形中心的高度（節點內座標），規格不同也對齊同一條水平線
const UNITS = { S: 1, M: 2, L: 3, XL: 4 };
export const unitsOf = (size) => UNITS[size] ?? 2;
// 尺寸：w/h = 寬高；規格越大圖形越大
export function geo(type, size) {
  const u = unitsOf(size);
  return {
    TRAFFIC_SOURCE: { w: 88, h: 88 },
    LOAD_BALANCER: { w: 98, h: 86 },
    WEB_SERVER: { w: 56 + 8 * u, h: 56 + 8 * u },
    CACHE: { w: 88, h: 88 },
    DATABASE: { w: 82, h: 46 + 15 * u },
    CDN: { w: 88, h: 88 },
    OBJECT_STORAGE: { w: 84, h: 74 },
    MESSAGE_QUEUE: { w: 112, h: 58 },
    WORKER: { w: 56 + 8 * u, h: 56 + 8 * u },
    API_GATEWAY: { w: 84, h: 88 },
    ID_GENERATOR: { w: 76, h: 76 },
    EXTERNAL_API: { w: 96, h: 76 },
  }[type] ?? { w: 64, h: 64 };
}
