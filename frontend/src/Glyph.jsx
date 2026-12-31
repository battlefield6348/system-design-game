// 元件圖形（SVG）與角落的植物裝飾；首頁、托盤、畫布共用
import { NODE_W, CY, TYPE_COLOR, DEAD_COLOR, JAM_COLOR, unitsOf } from './theme';

const cx = NODE_W / 2;
const poly = (pts) => `M${pts.map(([x, y]) => `${x},${y}`).join(' L')} Z`;

// 正面輪廓；LB、快取用粗圓角描邊把尖角磨圓，所以路徑本身往內縮
function shape(type, { w, h }) {
  const x0 = cx - w / 2, y0 = CY - h / 2;
  if (type === 'TRAFFIC_SOURCE' || type === 'CDN') return { d: `M${x0},${CY} a${w / 2},${w / 2} 0 1 0 ${w},0 a${w / 2},${w / 2} 0 1 0 ${-w},0 Z`, round: 0 };
  if (type === 'LOAD_BALANCER') {
    const a = w / 2 - 7, b = h / 2 - 7;
    return { d: poly([[cx - a, CY], [cx - a / 2, CY - b], [cx + a / 2, CY - b], [cx + a, CY], [cx + a / 2, CY + b], [cx - a / 2, CY + b]]), round: 14 };
  }
  if (type === 'CACHE') { const a = w / 2 - 8; return { d: poly([[cx, CY - a], [cx + a, CY], [cx, CY + a], [cx - a, CY]]), round: 16 }; }
  if (type === 'OBJECT_STORAGE') { const a = w / 2 - 6, b = h / 2 - 6; return { d: poly([[cx - a, CY - b], [cx + a, CY - b], [cx + a - 11, CY + b], [cx - a + 11, CY + b]]), round: 12 }; } // 水桶
  if (type === 'API_GATEWAY') { const a = w / 2 - 6, b = h / 2 - 6; return { d: `M${cx - a},${CY - b + 6} L${cx},${CY - b} L${cx + a},${CY - b + 6} V${CY + 4} Q${cx + a},${CY + b - 10} ${cx},${CY + b} Q${cx - a},${CY + b - 10} ${cx - a},${CY + 4} Z`, round: 12 }; } // 盾牌
  const r = 18;
  return { d: `M${x0 + r},${y0} h${w - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${h - 2 * r} a${r},${r} 0 0 1 ${-r},${r} h${2 * r - w} a${r},${r} 0 0 1 ${-r},${-r} v${2 * r - h} a${r},${r} 0 0 1 ${r},${-r} Z`, round: 0 };
}

// 資料庫：一疊圓盤，規格越大疊越多
function Discs({ g, size, c }) {
  const n = unitsOf(size) + 1, ry = 12, x0 = cx - g.w / 2, x1 = cx + g.w / 2, top = CY - g.h / 2, step = (g.h - 2 * ry) / n;
  return Array.from({ length: n }, (_, k) => n - 1 - k).map((i) => { // 由下往上疊
    const y = top + ry + i * step;
    return (
      <g key={i}>
        <path d={`M${x0},${y} v${step} a${g.w / 2},${ry} 0 0 0 ${g.w},0 v${-step} Z`} fill={c.face} stroke={c.side} strokeWidth="1.2" />
        <ellipse cx={cx} cy={y} rx={g.w / 2} ry={ry} fill={c.top} stroke={c.side} strokeWidth="1" />
        <rect x={x1 - 22} y={y + step / 2 + 6} width="10" height="4" rx="2" fill="#fff" opacity="0.9" />
      </g>
    );
  });
}

function Icon({ type, size }) {
  const line = { fill: 'none', stroke: '#fff', strokeWidth: 4.5, strokeLinecap: 'round', strokeLinejoin: 'round' };
  if (type === 'TRAFFIC_SOURCE') return <g><circle cx={cx} cy={CY} r="25" fill="#fff" opacity="0.8" /><circle cx={cx} cy={CY} r="12" fill={TYPE_COLOR[type].face} /></g>;
  if (type === 'LOAD_BALANCER') return <g><path d={`M${cx - 20},${CY} H${cx + 18} M${cx - 6},${CY} L${cx + 13},${CY - 18} M${cx - 6},${CY} L${cx + 13},${CY + 18}`} {...line} />{[[-20, 0], [18, 0], [13, -18], [13, 18]].map(([x, y]) => <circle key={`${x}${y}`} cx={cx + x} cy={CY + y} r="5.5" fill="#fff" />)}</g>;
  if (type === 'CACHE') return <path d={`M${cx + 5},${CY - 23} L${cx - 13},${CY + 4} H${cx - 1} L${cx - 5},${CY + 23} L${cx + 13},${CY - 5} H${cx + 1} Z`} fill="#fff" stroke="#fff" strokeWidth="3" strokeLinejoin="round" />;
  if (type === 'WEB_SERVER') { // 兩格機架；下方亮點數 = 規格大小
    const n = unitsOf(size);
    return (
      <g>
        {[-17, 0].map((y) => <g key={y}><rect x={cx - 20} y={CY + y} width="40" height="13" rx="5" fill="#fff" opacity="0.85" /><circle cx={cx + 12} cy={CY + y + 6.5} r="2.2" fill={TYPE_COLOR[type].side} /><circle cx={cx + 5} cy={CY + y + 6.5} r="2.2" fill={TYPE_COLOR[type].side} /></g>)}
        {Array.from({ length: n }, (_, i) => <circle key={i} cx={cx + (i - (n - 1) / 2) * 8} cy={CY + 21} r="2.6" fill="#fff" />)}
      </g>
    );
  }
  if (type === 'MESSAGE_QUEUE') return <g>{[-32, -11, 10].map((x) => <rect key={x} x={cx + x - 6} y={CY - 10} width="16" height="20" rx="5" fill="#fff" opacity="0.9" />)}<path d={`M${cx + 27},${CY - 9} l10,9 l-10,9`} {...line} /></g>; // 排成一列等著被拿走
  if (type === 'WORKER') { // 齒輪；下方亮點數 = 規格大小
    const n = unitsOf(size);
    return (
      <g>
        {[0, 45, 90, 135].map((a) => <rect key={a} x={cx - 4} y={CY - 22} width="8" height="32" rx="3" fill="#fff" transform={`rotate(${a} ${cx} ${CY - 6})`} />)}
        <circle cx={cx} cy={CY - 6} r="11.5" fill="#fff" /><circle cx={cx} cy={CY - 6} r="5" fill={TYPE_COLOR[type].side} />
        {Array.from({ length: n }, (_, i) => <circle key={i} cx={cx + (i - (n - 1) / 2) * 8} cy={CY + 21} r="2.6" fill="#fff" />)}
      </g>
    );
  }
  if (type === 'API_GATEWAY') return <path d={`M${cx - 20},${CY - 18} H${cx + 20} L${cx + 5},${CY} V${CY + 20} L${cx - 5},${CY + 14} V${CY} Z`} fill="#fff" stroke="#fff" strokeWidth="4" strokeLinejoin="round" />; // 漏斗：只放一部分過去
  if (type === 'ID_GENERATOR') return <path d={`M${cx - 6},${CY - 19} L${cx - 11},${CY + 19} M${cx + 11},${CY - 19} L${cx + 6},${CY + 19} M${cx - 19},${CY - 7} H${cx + 20} M${cx - 20},${CY + 8} H${cx + 19}`} {...line} />; // # 號碼
  if (type === 'EXTERNAL_API') return <g><path d={`M${cx - 4},${CY - 15} H${cx - 24} V${CY + 17} H${cx + 14} V${CY + 4}`} {...line} /><path d={`M${cx - 4},${CY + 2} L${cx + 23},${CY - 17} M${cx + 8},${CY - 18} H${cx + 24} V${CY - 3}`} {...line} /></g>; // 往外的箭頭
  if (type === 'CDN') { // 從中心往各地散開
    return <g>{[0, 60, 120, 180, 240, 300].map((a) => <g key={a} transform={`rotate(${a} ${cx} ${CY})`}><path d={`M${cx + 13},${CY} H${cx + 26}`} {...line} strokeWidth="3.5" /><circle cx={cx + 29} cy={CY} r="5" fill="#fff" /></g>)}<circle cx={cx} cy={CY} r="9" fill="#fff" /></g>;
  }
  if (type === 'OBJECT_STORAGE') { // 桶裡放著各種檔案
    return <g fill="#fff"><path d={`M${cx - 30},${CY - 19} H${cx + 30}`} {...line} strokeWidth="4" /><rect x={cx - 21} y={CY - 4} width="13" height="13" rx="3" /><circle cx={cx + 1} cy={CY + 3} r="7" /><path d={`M${cx + 17},${CY - 4} l7,13 h-14 Z`} stroke="#fff" strokeWidth="2" strokeLinejoin="round" /></g>;
  }
  return null;
}

// flat = 小圖示不畫光暈。copies = 總台數（分片 × 每片份數），後面疊出影子，最多畫三層。state：undefined 正常、'warn' 滿載或排隊、'jam' 塞滿、'boot' 開機或重啟中、'dead' 當機
export function Glyph({ type, g, size, state, flat, copies = 1 }) {
  const base = TYPE_COLOR[type] ?? DEAD_COLOR;
  const c = state === 'dead' ? DEAD_COLOR : state === 'jam' ? JAM_COLOR : base;
  const halo = state === 'jam' ? JAM_COLOR.face : state === 'warn' ? '#f2b63c' : c.top;
  const { d, round } = shape(type, g), db = type === 'DATABASE';
  const alarm = state === 'jam' || state === 'warn';
  const body = (fill) => ({ d, fill, stroke: fill, strokeWidth: round, strokeLinejoin: 'round' });
  return (
    <g opacity={state === 'boot' ? 0.45 : 1}>
      {!flat && <g className={alarm ? 'halo alarm' : 'halo'} fill={halo} stroke={halo} strokeLinejoin="round">
        <path d={d} strokeWidth={round + 34} opacity="0.13" /><path d={d} strokeWidth={round + 16} opacity="0.22" />
      </g>}
      {Array.from({ length: Math.min(3, copies - 1) }, (_, i) => Math.min(3, copies - 1) - i).map((k) => <path key={k} {...body(c.side)} opacity={0.75 - k * 0.15} transform={`translate(${k * 9} ${-k * 7})`} />)}
      {db ? <Discs g={g} size={size} c={c} /> : (
        <>
          <path {...body(c.side)} transform="translate(0 5)" />
          <path {...body(c.face)} />
          <path d={d} fill={c.top} opacity="0.55" transform={`translate(${cx} ${CY - 2}) scale(0.88) translate(${-cx} ${-CY})`} />
        </>
      )}
      {state === 'dead' ? <path d={`M${cx - 11},${CY - 11} l22,22 m0,-22 l-22,22`} stroke="#fff" strokeWidth="6" strokeLinecap="round" /> : <Icon type={type} size={size} />}
      {(state === 'jam' || state === 'dead') && (
        <g transform={`translate(${cx + g.w / 2 + 2} ${CY - g.h / 2 - 4})`}>
          <path d="M-9,8 L-13,18 L0,11 Z" fill="#cf4b48" /><circle r="13" fill="#cf4b48" stroke="#fff" strokeWidth="2.5" />
          <path d="M0,-6 V1 M0,6 V6.1" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
        </g>
      )}
    </g>
  );
}

const Bush = ({ side }) => (
  <svg className={`bush ${side}`} viewBox="0 0 260 190" aria-hidden="true">
    <circle cx="35" cy="95" r="75" fill="#dfe8bd" /><circle cx="180" cy="165" r="68" fill="#d8e5b8" /><circle cx="75" cy="165" r="78" fill="#c0d9a8" />
    <path d="M126,78 V56" stroke="#8cb56f" strokeWidth="4" strokeLinecap="round" /><path d="M126,58 C108,58 104,46 105,40 C118,39 126,46 126,58 C126,46 136,39 148,41 C148,50 140,59 126,58 Z" fill="#9cc47c" />
  </svg>
);
// 畫面左下、右下的灌木，純裝飾
export const Garden = () => <><Bush side="left" /><Bush side="right" /></>;

export const Stars = ({ n }) => <span role="img" aria-label={n ? `最佳 ${n} 顆星` : '尚未過關'} className="home-stars">{'★'.repeat(n)}<i>{'★'.repeat(3 - n)}</i></span>;
