// v2 遊戲畫面（?level=<id>；首頁見 Home.jsx，舊畫面用 ?legacy）：Go 引擎 (goSim*) 計算流量，每顆圓點 = 一次請求。規格見 DESIGN_V2.md。
import { useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Background, EdgeLabelRenderer, Handle, Position, useInternalNode, useNodesState, useReactFlow, useUpdateNodeInternals } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { loadLevels, saveStars } from './game';

const LEVEL_ID = new URLSearchParams(location.search).get('level'); // 關卡規劃見 LEVELS.md
const MAX_DOTS = 20000; // 超過才合併成「1 點 = N 請求」
const HOP_SEC = 0.25; // 圓點在線上移動的模擬秒數（純視覺）
const RETURN_HOP_SEC = 0.15;
const MIN_INSIDE_SEC = 0.2; // 在節點內處理的最短顯示時間（純視覺，讓「進入節點」看得見）
const RETURN_INSIDE_SEC = 0.1;

// 簡約風：淺灰白底、炭灰線條、一個靛藍強調色；元件只用淡淡的底色區分
const BG = '#f6f6f4';
const PANEL = '#efefec';
const CARD = '#ffffff';
const INK = '#2f2f2c'; // 線條與文字
const LINE = '#dcdcd6'; // 邊框、分隔線
const MUTED = '#8a8a84';
const HI = '#4257d8'; // 主要操作、星星
const ACCENT = '#d9534f'; // 壞事：丟棄、紅燈、失敗
const OK = '#3a9d6e';
const WARN = '#e0a63a';
const FONT = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif';
const MONO = 'ui-monospace, "JetBrains Mono", "SFMono-Regular", Consolas, monospace';
// 請求球從畫面上方隨機落下，掉進「入口」的漏斗，再從漏斗出口沿管線送到 LB 或伺服器
const TYPE_LABEL = { TRAFFIC_SOURCE: '入口', LOAD_BALANCER: '負載平衡器', WEB_SERVER: '網頁伺服器', CACHE: '快取', DATABASE: '資料庫' };
// 預設擺位：每種元件一排，同類第 n 台往右排開
const TYPE_POS = { TRAFFIC_SOURCE: [0, 0], LOAD_BALANCER: [0, 200], WEB_SERVER: [0, 400], CACHE: [-200, 600], DATABASE: [200, 600] };
// 請求球顏色依 HTTP 方法（色相沿用業界慣例：GET 藍、POST 綠、PUT 橘、PATCH 青、DELETE 紅），略降飽和度
const METHOD_COLOR = { GET: '#4a7fe0', POST: '#3aa676', PUT: '#e8913a', PATCH: '#2fa7b0', DELETE: '#e05252' };
// 黯淡色 = 原色混背景色，保留色相看得出是哪種請求被丟
const dim = (hex) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.4 + parseInt(BG.slice(i, i + 2), 16) * 0.6).toString(16).padStart(2, '0')).join('');
const colorOf = (p) => METHOD_COLOR[p.method] ?? MUTED;
const BALL_R = 4; // 球半徑（流程圖座標）
const GRAVITY = 900;
const PHYS_MAX = 1500; // 同時做碰撞的球超過這個數量就不算碰撞，維持效能
const PHYS_STEP = 1 / 120;
// --- 元件符號 ---
// 每種元件一個扁平輪廓 + 一種淡底色，一眼分得出：
// 入口 = 漏斗（灰）、伺服器 = 直立機箱（藍，規格越大槽位越多越高）、資料庫 = 圓柱（黃）、快取 = 六角形閃電（綠）、負載平衡器 = 菱形分流（紫）
const NODE_W = 170, BASE_Y = 150; // 節點寬；圖形底部高度（節點內座標）
const UNITS = { S: 1, M: 2, L: 3, XL: 4 };
// fill = 圖形底色（很淡），tag = 類型標籤色
const TYPE_COLOR = {
  TRAFFIC_SOURCE: { fill: '#ececea', tag: '#6b6b66' },
  WEB_SERVER: { fill: '#e3eafb', tag: '#4a6fd1' },
  DATABASE: { fill: '#f7efd6', tag: '#b8891a' },
  CACHE: { fill: '#dcf0e7', tag: '#2f9c76' },
  LOAD_BALANCER: { fill: '#ebe5fb', tag: '#7a5ad6' },
};
const TYPE_TAG = { TRAFFIC_SOURCE: 'ENTRY', WEB_SERVER: 'SERVER', DATABASE: 'DATABASE', CACHE: 'CACHE', LOAD_BALANCER: 'LOAD BALANCER' };
// 入口漏斗（節點內座標）：口在頂部、半寬 36；頸在底部往上 22、半寬 9；出口在底部。繪圖與物理共用
const FUNNEL = { h: 64, rimHalf: 36, neck: 22, neckHalf: 9 };
// 尺寸：w/h = 寬高；hw = 半寬、cy = 管線接點高度、seat = 頂部（漏斗放這）
function geo(type, size) {
  const t = {
    WEB_SERVER: { w: 58, h: 22 * (UNITS[size] ?? 2) + 14 },
    DATABASE: { w: 66, h: size ? 14 * (UNITS[size] ?? 2) + 32 : 60 }, // 有選規格時越大越高
    CACHE: { w: 68, h: 60 },
    LOAD_BALANCER: { w: 78, h: 60 },
  }[type];
  if (type === 'TRAFFIC_SOURCE') return { w: FUNNEL.rimHalf * 2, h: FUNNEL.h, hw: FUNNEL.neckHalf, cy: BASE_Y - 8, seat: BASE_Y - FUNNEL.h, bottom: BASE_Y }; // 管線從漏斗出口接出
  const g = t ?? { w: 60, h: 50 };
  return { ...g, hw: g.w / 2, cy: BASE_Y - g.h / 2, seat: BASE_Y - g.h, bottom: BASE_Y };
}

// 輪廓路徑（同一條路徑印兩次：錯位的油墨層 + 深藍描線層）
function outline(type, g) {
  const cx = NODE_W / 2, x0 = cx - g.w / 2, x1 = cx + g.w / 2, y0 = BASE_Y - g.h, y1 = BASE_Y;
  if (type === 'DATABASE') {
    const ry = 9;
    return `M${x0},${y0 + ry} A${g.w / 2},${ry} 0 0 1 ${x1},${y0 + ry} L${x1},${y1 - ry} A${g.w / 2},${ry} 0 0 1 ${x0},${y1 - ry} Z`;
  }
  if (type === 'CACHE') {
    const r = g.h / 2, cy = BASE_Y - r;
    return Array.from({ length: 6 }, (_, i) => { const a = (Math.PI / 3) * i; return `${i ? 'L' : 'M'}${cx + r * 1.13 * Math.cos(a)},${cy + r * Math.sin(a)}`; }).join(' ') + ' Z';
  }
  if (type === 'TRAFFIC_SOURCE') return `M${cx - FUNNEL.rimHalf},${y0} H${cx + FUNNEL.rimHalf} L${cx + FUNNEL.neckHalf},${y1 - FUNNEL.neck} V${y1} H${cx - FUNNEL.neckHalf} V${y1 - FUNNEL.neck} Z`;
  if (type === 'LOAD_BALANCER') return `M${cx},${y0} L${x1},${(y0 + y1) / 2} L${cx},${y1} L${x0},${(y0 + y1) / 2} Z`;
  const r = 7;
  return `M${x0 + r},${y0} H${x1 - r} Q${x1},${y0} ${x1},${y0 + r} V${y1 - r} Q${x1},${y1} ${x1 - r},${y1} H${x0 + r} Q${x0},${y1} ${x0},${y1 - r} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} Z`;
}

// 元件內部的細節（深藍墨）
function Details({ type, g, led }) {
  const cx = NODE_W / 2, y0 = BASE_Y - g.h, stroke = { stroke: INK, strokeWidth: 2, strokeLinecap: 'round', fill: 'none' };
  const dot = (x, y) => <circle cx={x} cy={y} r="3" fill={led} stroke={INK} strokeWidth="1.5" />;
  if (type === 'DATABASE') {
    const ry = 9, x0 = cx - g.w / 2, x1 = cx + g.w / 2, band = (y) => <path d={`M${x0},${y} A${g.w / 2},${ry} 0 0 0 ${x1},${y}`} {...stroke} />;
    return <g><path d={`M${x0},${y0 + ry} A${g.w / 2},${ry} 0 0 0 ${x1},${y0 + ry}`} {...stroke} />{band(y0 + ry + 16)}{band(y0 + ry + 31)}{dot(x1 - 12, BASE_Y - 12)}</g>;
  }
  if (type === 'CACHE') { // 閃電 = 快
    const cy = BASE_Y - g.h / 2;
    return <g><path d={`M${cx + 4},${cy - 18} L${cx - 9},${cy + 3} L${cx + 1},${cy + 3} L${cx - 4},${cy + 18} L${cx + 10},${cy - 4} L${cx},${cy - 4} Z`} fill={INK} />{dot(cx + 24, cy + 12)}</g>;
  }
  if (type === 'TRAFFIC_SOURCE') return <path d={`M${cx},${y0 + 10} V${BASE_Y - FUNNEL.neck - 4} M${cx - 7},${BASE_Y - FUNNEL.neck - 11} L${cx},${BASE_Y - FUNNEL.neck - 4} L${cx + 7},${BASE_Y - FUNNEL.neck - 11}`} {...stroke} />;
  if (type === 'LOAD_BALANCER') { // 一進三出
    const cy = BASE_Y - g.h / 2;
    return <g><path d={`M${cx - 24},${cy} H${cx - 4} M${cx - 4},${cy} L${cx + 18},${cy - 12} M${cx - 4},${cy} H${cx + 20} M${cx - 4},${cy} L${cx + 18},${cy + 12}`} {...stroke} />{[[18, -12], [20, 0], [18, 12]].map(([x, y]) => <circle key={y} cx={cx + x} cy={cy + y} r="3" fill={INK} />)}{dot(cx, BASE_Y - 10)}</g>;
  }
  const n = UNITS[Object.keys(UNITS).find((k) => 22 * UNITS[k] + 14 === g.h)] ?? Math.round((g.h - 14) / 22);
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const y = y0 + 12 + i * 22;
        return <g key={i}><path d={`M${cx - 18},${y + 5} H${cx + 6}`} {...stroke} />{dot(cx + 16, y + 5)}{i > 0 && <path d={`M${cx - 29},${y - 6} H${cx + 29}`} stroke={INK} strokeWidth="1.5" strokeDasharray="2 3" />}</g>;
      })}
    </g>
  );
}

function Glyph({ type, g, led, jam }) {
  const d = outline(type, g), c = TYPE_COLOR[type] ?? TYPE_COLOR.TRAFFIC_SOURCE;
  return (
    <g>
      {jam?.color === ACCENT && <path className="jam" d={d} fill="none" stroke={ACCENT} strokeWidth="8" strokeLinejoin="round" />}
      <path d={d} fill={jam?.fill ?? c.fill} stroke={jam?.color === ACCENT ? ACCENT : INK} strokeWidth="1.75" strokeLinejoin="round" />
      <Details type={type} g={g} led={led} />
    </g>
  );
}

// 塞車狀態：滿載（處理不完）→ 排隊（積壓中）→ 塞滿（開始丟棄）。節點本身變色＋閃框，排隊的球蓋住也看得出塞在哪
function jamOf(type, s) {
  if (!s || type === 'TRAFFIC_SOURCE') return null;
  const q = s.max_queue ? Math.min(1, s.backlog / s.max_queue) : 0;
  if (s.drop_rps > 0.01) return { level: 'drop', q: 1, color: ACCENT, fill: '#f6d3d1', label: `塞滿 · 丟 ${s.drop_rps.toFixed(1)}/s` };
  if (s.backlog >= 1) return { level: 'queue', q, color: q > 0.6 ? ACCENT : WARN, fill: q > 0.6 ? '#f6d3d1' : '#f9e6c4', label: `排隊 ${Math.round(s.backlog)}` };
  if (s.capacity && s.in_rps / s.capacity > 0.95) return { level: 'full', q: 0, color: WARN, fill: '#f9e6c4', label: '滿載' };
  return null;
}

// 左側量表：積壓／佇列上限
function QueueMeter({ g, jam }) {
  const x = NODE_W / 2 - g.w / 2 - 20;
  return (
    <g>
      {jam.color === ACCENT && <rect className="jam" x={x - 3} y={g.seat - 3} width="16" height={g.h + 6} rx="8" fill={ACCENT} />}
      <rect x={x} y={g.seat} width="10" height={g.h} rx="5" fill={CARD} stroke={jam.color} strokeWidth="1.5" />
      <rect x={x + 2} y={g.bottom - 2 - (g.h - 4) * jam.q} width="6" height={(g.h - 4) * jam.q} rx="3" fill={jam.color} />
    </g>
  );
}

// 元件托盤：卡片拖進畫布放在想要的位置，或點一下放到預設位置；同一種可以放很多台
// 暫停時點選請求球顯示的小卡：這顆請求是什麼、現在在哪、走過哪些地方
function DotInfo({ d, t, profile, name, onClose }) {
  const where = {
    fall: '正掉進入口',
    queue: `在 ${name(d.at)} 門口排隊${d.wait > d.t ? `，還要等 ${(d.wait - d.t).toFixed(1)}s` : ''}`,
    inside: `在 ${name(d.at)} 裡處理中`,
    hop: d.returning ? `帶著回應從 ${name(d.from)} 回到 ${name(d.to)}` : `從 ${name(d.from)} 送往 ${name(d.to)}`,
    dead: `在 ${name(d.at)} 被丟掉了（塞滿）`,
  }[d.state];
  return (
    <div style={{ position: 'absolute', left: Math.max(8, (d.sx ?? 0) + 14), top: Math.max(8, (d.sy ?? 0) - 10), width: 230, padding: '10px 12px', borderRadius: 8, background: CARD, border: `1px solid ${LINE}`, borderLeft: `3px solid ${d.color}`, boxShadow: '0 4px 16px rgba(0,0,0,0.08)', fontSize: 13, lineHeight: 1.7 }}>
      <button aria-label="關閉" onClick={onClose} style={{ position: 'absolute', top: 4, right: 6, border: 'none', background: 'none', color: MUTED, cursor: 'pointer', fontSize: 15 }}>×</button>
      <div style={{ fontWeight: 600 }}>{profile?.name ?? d.profile}</div>
      {profile && <div style={{ color: MUTED, fontFamily: 'monospace' }}>{profile.method} {profile.path}</div>}
      <div>{where}</div>
      <div style={{ color: MUTED }}>路線：{['使用者', ...d.path.map(name)].join(' → ')}</div>
      <div style={{ color: MUTED }}>已經過 {Math.max(0, t - d.born).toFixed(1)}s</div>
    </div>
  );
}

const PARTS = [
  { type: 'WEB_SERVER', prefix: 's', name: '伺服器', price: 0.02 },
  { type: 'LOAD_BALANCER', prefix: 'lb', name: '負載平衡器', price: 0.02 },
  { type: 'CACHE', prefix: 'c', name: '快取', price: 0.03 },
  { type: 'DATABASE', prefix: 'db', name: '資料庫', price: 0.032 },
];
// 資料庫只能放一台：副本與分片在第 4 章開放
const isFull = (type, placed) => type === 'DATABASE' && placed.some((x) => x.type === type);
function Tray({ parts, placed, onAdd }) {
  return (
    <div style={{ position: 'absolute', left: 16, top: 16, display: 'flex', flexDirection: 'column', gap: 10, zIndex: 5 }}>
      <span style={{ fontSize: 11, color: MUTED, letterSpacing: 1 }}>元件</span>
      {parts.map((pt) => {
        const g = geo(pt.type, 'M'), n = placed.filter((x) => x.type === pt.type).length, full = isFull(pt.type, placed);
        return (
          <button key={pt.type} className="part-card" draggable={!full} disabled={full} onClick={() => onAdd(pt)}
            onDragStart={(e) => { e.dataTransfer.setData('application/sdg-part', pt.type); e.dataTransfer.effectAllowed = 'copy'; }}
            title={full ? '只能放一台資料庫' : '拖進畫布放置，或點一下放到預設位置'}
            style={{ position: 'relative', width: 96, padding: '10px 6px 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, background: CARD, border: `1px solid ${INK}`, borderRadius: 10, boxShadow: '0 3px 0 rgba(0,0,0,0.12)', cursor: full ? 'default' : 'grab', opacity: full ? 0.5 : 1, fontFamily: FONT, color: INK }}>
            {n > 0 && <span style={{ position: 'absolute', top: -7, right: -7, minWidth: 20, height: 20, borderRadius: 10, background: INK, color: BG, fontFamily: MONO, fontSize: 11, fontWeight: 700, display: 'grid', placeItems: 'center' }}>{n}</span>}
            <svg width="56" height="44" viewBox={`${NODE_W / 2 - g.w / 2 - 3} ${g.seat - 3} ${g.w + 6} ${g.h + 6}`}>
              <Glyph type={pt.type} g={g} led={CARD} />
            </svg>
            <span style={{ fontSize: 12, fontWeight: 600 }}>{pt.name}</span>
            <span style={{ fontFamily: MONO, fontSize: 10, color: MUTED }}>${pt.price}/s 起</span>
          </button>
        );
      })}
    </div>
  );
}

const FAULT_LABEL = { crash: '當機', slow_db: '變慢', cache_flush: '快取回填中' };
function GlyphNode({ id, data, selected }) {
  const s = data.stat;
  const load = loadOf(s);
  const g = geo(data.type, data.size);
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => updateNodeInternals(id), [id, g.cy, g.hw, updateNodeInternals]); // 換規格後接點位置變了，要請 React Flow 重新量測
  const down = (data.instances?.length > 0 && data.instances.every((m) => m.deploy_left > 0)) || s?.down_left > 0 || s?.fault === 'crash';
  // 拉管線：直接從機器圖形拖到別的元件身上放開（整個圖形就是出口）；移動元件改拖下方標籤
  const out = { left: NODE_W / 2, top: (g.seat + g.bottom) / 2, right: 'auto', transform: 'translate(-50%, -50%)', width: g.w + 12, height: g.h + 12, minWidth: 0, minHeight: 0, borderRadius: 8, background: 'transparent', border: 'none' };
  const into = { left: NODE_W / 2, top: g.cy, right: 'auto', transform: 'translate(-50%, -50%)', width: 1, height: 1, minWidth: 0, minHeight: 0, opacity: 0 };
  const led = down ? CARD : s?.in_rps ? loadColor(load) : CARD;
  const jam = down ? null : jamOf(data.type, s);
  return (
    <div style={{ width: NODE_W, display: 'flex', flexDirection: 'column', alignItems: 'center', fontFamily: FONT, color: INK }}>
      <svg width={NODE_W} height={BASE_Y + 4} style={{ overflow: 'visible', opacity: down ? 0.4 : 1 }}>
        <Glyph type={data.type} g={g} led={led} jam={jam} />
        {jam && jam.level !== 'full' && <QueueMeter g={g} jam={jam} />}
      </svg>
      <div className="node-drag" title="拖曳移動" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', cursor: 'grab' }}>
      <span style={{ fontFamily: MONO, fontSize: 9, fontWeight: 700, letterSpacing: 1.5, color: '#fff', background: (TYPE_COLOR[data.type] ?? TYPE_COLOR.TRAFFIC_SOURCE).tag, padding: '1px 7px', borderRadius: 3, marginTop: 6 }}>{TYPE_TAG[data.type] ?? data.type}</span>
      <span style={{ fontSize: 12, fontWeight: 600, marginTop: 4 }}>{data.label}{data.size && <span style={{ color: MUTED, fontWeight: 400 }}> · {data.size}</span>}</span>
      <span style={{ fontFamily: MONO, fontSize: 11, marginTop: 2, color: down ? MUTED : s?.drop_rps > 0.01 ? ACCENT : MUTED }}>
        {down ? (s?.fault === 'crash' ? '停止服務' : s?.down_left > 0 ? `重啟中 ${Math.ceil(s.down_left)}s` : '重啟中…') : id === 'u' ? `${(s?.in_rps ?? 0).toFixed(1)} req/s` : s ? `${Math.round(load * 100)}% · ${s.latency_ms.toFixed(0)}ms` : '—'}
      </span>
      {s?.fault && <span style={{ marginTop: 3, padding: '1px 8px', borderRadius: 9, background: ACCENT, color: '#fff', fontSize: 11, fontWeight: 700 }}>{FAULT_LABEL[s.fault]} {Math.ceil(s.fault_left)}s</span>}
      {jam && <span style={{ marginTop: 3, padding: '1px 8px', borderRadius: 9, background: jam.color, color: '#fff', fontSize: 11, fontWeight: 700 }}>{jam.label}</span>}
      </div>
      {id !== 'u' && <span style={{ width: 64, height: 6, marginTop: 4, border: `1px solid ${LINE}`, borderRadius: 3, overflow: 'hidden', background: CARD }}>
        <span style={{ display: 'block', width: `${load * 100}%`, height: '100%', background: loadColor(load), transition: 'width 0.25s' }} />
      </span>}
      {data.instances?.length > 0 && <Machines data={data} />}
      {selected && id !== 'u' && ( // 點一下元件：換規格（上線前免費，之後要停機）或移除
        <div className="nodrag" style={{ marginTop: 6, display: 'flex', gap: 4, alignItems: 'center', padding: 4, background: CARD, border: `1px solid ${INK}`, borderRadius: 8, boxShadow: '0 3px 0 rgba(0,0,0,0.12)' }}>
          {data.sizes && Object.entries(data.sizes).map(([k, v]) => (
            <button key={k} onClick={() => data.onSize(k)} title={`每秒 ${v.qps} 個請求，$${v.cost.toFixed(2)}/秒；遊戲開始後換規格要停機`}
              style={{ padding: '3px 7px', borderRadius: 5, border: 'none', cursor: 'pointer', fontFamily: MONO, fontSize: 11, fontWeight: 700, background: data.size === k ? INK : PANEL, color: data.size === k ? BG : INK }}>{k}</button>
          ))}
          <button onClick={data.onRemove} title="移除（連到它的管線會一起刪掉）" style={{ padding: '3px 7px', borderRadius: 5, border: 'none', cursor: 'pointer', fontSize: 12, background: PANEL, color: ACCENT }}>✕</button>
        </div>
      )}
      {id !== 'u' && <Handle type="target" position={Position.Left} style={into} />}
      <Handle type="source" position={Position.Right} className="pipe-grip" style={out} title="拖到另一個元件，拉出管線" />
    </div>
  );
}
const nodeTypes = { glyph: GlyphNode };

// 管線：淡藍墨的寬帶 + 中間一條虛線（像輸送帶），球沿著它滾
// 點標籤切換這條管線放行哪些請求（全部 → 讀 → 寫）；雙擊管線刪除
const TRAFFIC_LABEL = { '': '全部', read: '讀', write: '寫' };
const NEXT_TRAFFIC = { '': 'read', read: 'write', write: '' };
// 管線是二次貝茲曲線：bend = 曲線中點相對直線中點的位移（流程圖座標），控制點 = 中點 + 2×bend，曲線剛好通過拖曳點
const bezier = (p0, p1, p2, t) => ({ x: (1 - t) ** 2 * p0.x + 2 * (1 - t) * t * p1.x + t ** 2 * p2.x, y: (1 - t) ** 2 * p0.y + 2 * (1 - t) * t * p1.y + t ** 2 * p2.y });
// 浮動管線：不限左右，管線從元件中心出發、接在元件外緣（橢圓）面向控制點的位置
function anchorOf(n) {
  if (!n) return null;
  const p = n.internals.positionAbsolute, g = geo(n.data?.type, n.data?.size), funnel = n.data?.type === 'TRAFFIC_SOURCE';
  return { x: p.x + NODE_W / 2, y: p.y + g.cy, rx: funnel ? 12 : g.hw + 6, ry: funnel ? 12 : g.h / 2 + 6, p, g };
}
const edgePoint = (a, toward) => {
  const dx = toward.x - a.x, dy = toward.y - a.y, k = 1 / (Math.sqrt((dx / a.rx) ** 2 + (dy / a.ry) ** 2) || 1);
  return { x: a.x + dx * k, y: a.y + dy * k };
};
// bend = 控制點相對兩元件中心連線中點的位移的一半（直線時為 0）
function pipeGeom(a, b, bend) {
  const bd = bend ?? { x: 0, y: 0 }, mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const p1 = { x: mid.x + 2 * bd.x, y: mid.y + 2 * bd.y };
  return { p0: edgePoint(a, p1), p1, p2: edgePoint(b, p1), mid };
}
function PipeEdge({ source, target, data }) {
  const { screenToFlowPosition } = useReactFlow();
  const a = anchorOf(useInternalNode(source)), b = anchorOf(useInternalNode(target));
  // 標籤平常收起，免得壓到節點文字；滑到管線上才出現（離開稍等一下，讓游標移得到標籤上）
  const [hover, setHover] = useState(false);
  const leave = useRef(0);
  const enter = () => { clearTimeout(leave.current); setHover(true); };
  const exit = () => { leave.current = setTimeout(() => setHover(false), 300); };
  if (!a || !b) return null;
  const { p0, p1, p2, mid } = pipeGeom(a, b, data.bend);
  const { x: px, y: py } = bezier(p0, p1, p2, 0.5); // 拖曳點（曲線中點）
  const d = `M${p0.x},${p0.y} Q${p1.x},${p1.y} ${p2.x},${p2.y}`;
  // 拖曳中點把管線拉彎（讓曲線中點跟著游標）；雙擊中點恢復直線
  const startBend = (e) => {
    e.stopPropagation();
    const move = (ev) => {
      const f = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      data.onBend({ x: (2 * f.x - (p0.x + p2.x) / 2 - mid.x) / 2, y: (2 * f.y - (p0.y + p2.y) / 2 - mid.y) / 2 });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const at = (x, y) => ({ position: 'absolute', pointerEvents: 'all', transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` });
  return (
    <>
      <path d={d} fill="none" stroke="transparent" strokeWidth={22} style={{ pointerEvents: 'stroke' }} onPointerEnter={enter} onPointerLeave={exit} />
      <path d={d} fill="none" stroke="#e6e6e1" strokeWidth={12} strokeLinecap="round" />
      <path d={d} fill="none" stroke="#c9c9c2" strokeWidth={1} strokeDasharray="3 5" />
      <EdgeLabelRenderer>
        <div className="nodrag nopan" title="拖曳調整曲線；雙擊恢復直線" onPointerDown={startBend} onPointerEnter={enter} onPointerLeave={exit} onDoubleClick={(e) => { e.stopPropagation(); data.onBend(null); }}
          style={{ ...at(px, py), width: 10, height: 10, borderRadius: 5, background: CARD, border: `1.5px solid ${MUTED}`, cursor: 'grab' }} />
        {(hover || data.traffic) && <span className="nodrag nopan" onPointerEnter={enter} onPointerLeave={exit} style={{ ...at(px, py - 18), zIndex: hover ? 10 : 0, display: 'inline-flex', fontFamily: FONT, fontSize: 11, fontWeight: 600, background: CARD, border: `1px solid ${LINE}`, borderRadius: 4, overflow: 'hidden' }}>
          <button title="點一下切換：全部 → 讀 → 寫" onClick={data.onCycle}
            style={{ cursor: 'pointer', font: 'inherit', color: data.traffic ? INK : MUTED, padding: '0 6px', background: 'none', border: 'none' }}>
            {TRAFFIC_LABEL[data.traffic]}
          </button>
          {hover && <button title="刪除這條管線" onClick={data.onRemove}
            style={{ cursor: 'pointer', font: 'inherit', color: MUTED, padding: '0 5px', background: 'none', border: 'none', borderLeft: `1px solid ${LINE}` }}>
            ×
          </button>}
        </span>}
      </EdgeLabelRenderer>
    </>
  );
}
const edgeTypes = { pipe: PipeEdge };

// 程式碼等級（與 internal/domain/sim/code.go 的 tiers 同步）：花錢請越高級的工程師，處理請求越快
const TIERS = {
  low: { name: '實習生', short: '低', price: 0 },
  mid: { name: '一般工程師', short: '中', price: 4 },
  high: { name: '資深工程師', short: '高', price: 10 },
};
const NEXT_TIER = { low: 'mid', mid: 'high' };

// 伺服器機器大小（與 internal/domain/sim/sim.go 的 sizes 同步）：越大越不划算，遊戲開始後換規格要停機
const SIZES = { S: { qps: 10, cost: 0.02 }, M: { qps: 40, cost: 0.05 }, L: { qps: 100, cost: 0.15 }, XL: { qps: 200, cost: 0.40 } };
const DB_SIZES = { S: { qps: 15, cost: 0.032 }, M: { qps: 60, cost: 0.08 }, L: { qps: 150, cost: 0.24 }, XL: { qps: 300, cost: 0.64 } }; // 與 Go sizedQPS/sizes 一致
const SIZE_TABLE = { WEB_SERVER: SIZES, DATABASE: DB_SIZES }; // 可選規格的元件
const tierOf = (code, pid) => code?.[pid] ?? 'low';
const sameCode = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].every((k) => tierOf(a, k) === tierOf(b, k));
const loadOf = (s) => (s && s.max_queue ? Math.min(1, Math.max(s.backlog / s.max_queue, s.capacity ? s.in_rps / s.capacity : 0)) : 0);
const loadColor = (l) => (l > 0.85 ? ACCENT : l > 0.6 ? WARN : OK);

// 伺服器裡的每台機器：顯示跑的版本；點一台＝只部署這台（滾動部署），「全部部署」＝一起換（會停機）
function Machines({ data }) {
  const stale = data.instances.map((m, i) => (m.deploy_left > 0 || sameCode(m.code, data.latest) ? -1 : i)).filter((i) => i >= 0);
  const chip = { minWidth: 22, padding: '1px 5px', borderRadius: 4, border: `1px solid ${LINE}`, fontSize: 11, color: INK, background: CARD, fontFamily: MONO, cursor: 'pointer' };
  return (
    <div className="nodrag" style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 3, justifyContent: 'center' }}>
      {data.instances.map((m, i) => {
        const deploying = m.deploy_left > 0;
        const outdated = !deploying && stale.includes(i);
        const tiers = data.profiles.map((p) => TIERS[tierOf(m.code, p.id)].short).join('');
        return (
          <button key={i} style={{ ...chip, border: `1px ${outdated ? 'dashed' : 'solid'} ${outdated ? HI : LINE}`, color: deploying ? MUTED : INK }}
            title={deploying ? '重啟中，暫停接客' : outdated ? '舊版本，點一下部署最新程式碼' : '已是最新版本'}
            disabled={deploying || !outdated} onClick={() => data.onDeploy([i])}>
            {deploying ? `${Math.ceil(m.deploy_left)}s` : `${outdated ? '↑' : ''}${tiers}`}
          </button>
        );
      })}
      {stale.length > 0 && <button style={{ ...chip, background: HI, color: BG, border: `1px solid ${HI}` }} title="所有舊版本機器一起部署，期間不接客" onClick={() => data.onDeploy(stale)}>部署全部</button>}
    </div>
  );
}

// 玩家的架構選擇 → 引擎吃的 Design JSON
// 教學：各功能的用途（只在這裡說明，關卡進行中只描述情境與需求）
const COMPONENT_HELP = {
  WEB_SERVER: ['伺服器', '處理請求。容量由機器規格與台數決定，超過容量的請求會排隊，排滿就被丟棄。'],
  LOAD_BALANCER: ['負載平衡器', '把進來的流量平均分給後面的多台伺服器，並跳過當機、開機或重啟中的機器。'],
  CACHE: ['快取', '存放常被讀取的資料，命中的讀取直接回應，不必往後送。沒命中的要往後查，所以後面一定要接資料來源。'],
  DATABASE: ['資料庫', '永久保存資料，寫入的請求要送到這裡才算完成。'],
};
function Help({ components, onClose }) {
  const row = (title, text) => (
    <div key={title} style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: 12, padding: '8px 0', borderTop: `1px solid ${LINE}` }}>
      <b style={{ fontSize: 13 }}>{title}</b><span style={{ fontSize: 13, lineHeight: 1.7, color: INK }}>{text}</span>
    </div>
  );
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(246,246,244,0.85)', zIndex: 10 }}>
      <div style={{ width: 'min(620px, 92%)', maxHeight: '90%', overflowY: 'auto', padding: '20px 24px', borderRadius: 10, background: CARD, border: `1px solid ${LINE}`, boxShadow: '0 8px 24px rgba(0,0,0,0.08)' }}>
        <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>說明</div>
        {row('目標', '關卡時間內讓右側需求清單維持達成。需求亮紅燈超過寬限秒數就失敗。')}
        {row('評分', '三顆星各自獨立：過關、總花費不超過門檻、整場滿意度達標。滿意度是準時完成的請求占全部請求的比例，被丟棄或太慢都算不滿意。門檻寫在右側「評分」。')}
        {row('請求球', '每顆球是一個請求，顏色代表 HTTP 方法（GET 藍、POST 綠、PUT 橘、PATCH 青、DELETE 紅）。變淡彈開的球是被丟棄的請求。')}
        {row('入口', '所有請求從畫面上方落進入口，再沿管線送進系統。')}
        {row('元件', '從畫布左側的元件托盤把卡片拖進畫布放置，或點一下放到預設位置，除了資料庫只能放一台，其他都可以放很多台。點一下畫布上的元件可以換規格或移除（也可以按 Backspace）。')}
        {row('管線', '按住元件圖形拖到另一個元件放開即可建立。入口、快取只有一個出口，伺服器每種目的地各一條，只有負載平衡器能一對多；超過時新管線會取代舊的。要移動元件請拖它下方的名稱。滑到管線上會出現標籤，決定這條管線放行哪些請求（全部／讀／寫）；拖曳中點可調整曲線；按 × 或雙擊管線刪除。')}
        {components.filter((c) => COMPONENT_HELP[c]).map((c) => row(...COMPONENT_HELP[c]))}
        {row('機器規格', '伺服器和資料庫各自選 S／M／L／XL，決定每秒可處理的請求數與每秒成本。遊戲開始後換規格，那台機器要停機重啟；新增的伺服器和資料庫也要 8 秒開機。')}
        {row('突發事件', '流量暴增、伺服器當機、資料庫變慢、快取清空。受影響的元件下方會顯示紅色標籤與剩餘秒數，時間到自動恢復。有些事件沒有預告，平常就要留備援。')}
        {row('重寫程式碼', '花錢提升某類請求的處理效率；新版本要點機器下方的版本標籤部署才會生效，部署期間該台機器不接流量。')}
        {row('數據', '完成／丟棄／延遲是每類請求的狀況；滿意度影響之後的人潮成長；成本是每秒花費，已花是累計。')}
        {row('預告', '重大事件發生前，左下角會出現預告並倒數；事件帶來的流量會在幾十秒內慢慢爬升。遊戲不會自己暫停。')}
        {row('存檔', '一章是一場連續的遊戲，架構會一路延續。每段情境開頭自動存檔；失敗時可以帶著當時的架構回到存檔點重來，或整章重來。')}
        {row('時間', '按「開始」後開始計時，可隨時暫停（空白鍵）、切換倍速或重來；暫停時點請求球可看它的詳細資訊。開始前調整都不用停機。')}
        <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{ padding: '6px 16px', background: HI, color: '#fff', border: `1px solid ${HI}`, borderRadius: 8, cursor: 'pointer', fontFamily: FONT, fontSize: 13, fontWeight: 600 }}>開始</button>
        </div>
      </div>
    </div>
  );
}

// 元件由玩家從托盤放置（同類可以很多台），管線由玩家自己拉；被移除的元件連帶移除它的管線
function buildDesign(parts, conns) {
  const comps = [{ id: 'u', type: 'TRAFFIC_SOURCE' }, ...parts.map((pt) => ({ id: pt.id, type: pt.type, properties: pt.size ? { size: pt.size } : {} }))];
  const ids = new Set(comps.map((c) => c.id));
  return { id: 'proto', components: comps, connections: conns.filter((c) => ids.has(c.from_id) && ids.has(c.to_id)) };
}

// 從 to 能不能沿現有管線走回 from（會形成迴圈）
function reaches(conns, from, to) {
  const seen = new Set(), stack = [to];
  while (stack.length) {
    const n = stack.pop();
    if (n === from) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const c of conns) if (c.from_id === n) stack.push(c.to_id);
  }
  return false;
}

function Inner() {
  const [parts, setParts] = useState([]); // 玩家放的元件 {id, type, n, size}；開局只有入口
  const [conns, setConns] = useState([]); // 玩家拉的管線
  const [levelInfo, setLevelInfo] = useState(null);
  const [levels, setLevels] = useState([]);
  const has = (type) => levelInfo?.components.includes(type); // 只顯示本關開放的組件
  const design = useMemo(() => buildDesign(parts, conns), [parts, conns]);
  const seq = useRef(0);
  const addPart = (pt, at) => {
    if (isFull(pt.type, parts)) return;
    const id = `${pt.prefix}${++seq.current}`;
    if (at) dropAt.current[id] = at;
    setParts((ps) => {
      const same = ps.filter((x) => x.type === pt.type);
      return [...ps, { id, type: pt.type, n: Math.max(0, ...same.map((x) => x.n)) + 1, size: SIZE_TABLE[pt.type] ? 'S' : undefined }];
    });
  };
  const removePart = (id) => {
    setParts((ps) => ps.filter((x) => x.id !== id));
    setConns((cs) => cs.filter((c) => c.from_id !== id && c.to_id !== id));
  };
  const setSize = (id, size) => setParts((ps) => ps.map((x) => (x.id === id ? { ...x, size } : x)));
  const onConnect = ({ source, target }) => {
    if (source === target || target === 'u' || conns.some((c) => c.from_id === source && c.to_id === target)) return; // 入口只出不進
    const typeOf = (id) => (id === 'u' ? 'TRAFFIC_SOURCE' : parts.find((x) => x.id === id)?.type);
    const src = typeOf(source), dst = typeOf(target);
    if (src === 'DATABASE') { setErr('資料庫是終點，不能再往外接'); return; }
    // 出口限制：只有負載平衡器能一對多；伺服器每種目的地各一條（例如同時接快取和資料庫）；其他只有一個出口。超過就由新管線取代舊的
    const replaced = (c) => c.from_id === source && src !== 'LOAD_BALANCER' && (src !== 'WEB_SERVER' || typeOf(c.to_id) === dst);
    const kept = design.connections.filter((c) => !replaced(c));
    if (reaches(kept, source, target)) { setErr('管線不能接成迴圈'); return; }
    setErr('');
    setConns((cs) => [...cs.filter((c) => !replaced(c)), { from_id: source, to_id: target, traffic_type: '' }]);
  };
  // 依起訖點找管線更新（拖曳中物件會一直換新，不能用物件本身比對）
  const updateConn = (c, f) => setConns((cs) => cs.map((x) => (x.from_id === c.from_id && x.to_id === c.to_id ? f(x) : x)));
  const removeConn = (id) => setConns((cs) => cs.filter((c) => `${c.from_id}-${c.to_id}` !== id));
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const handleNodesChange = (changes) => { // 按 Delete 刪節點 = 移除元件
    changes.forEach((c) => { if (c.type === 'remove') removePart(c.id); });
    onNodesChange(changes.filter((c) => c.type !== 'remove'));
  };
  const edges = useMemo(() => design.connections.map((c) => ({
    id: `${c.from_id}-${c.to_id}`, source: c.from_id, target: c.to_id, type: 'pipe',
    data: {
      traffic: c.traffic_type ?? '', bend: c.bend,
      onCycle: () => updateConn(c, (x) => ({ ...x, traffic_type: NEXT_TRAFFIC[x.traffic_type ?? ''] })),
      onBend: (bend) => updateConn(c, (x) => ({ ...x, bend })),
      onRemove: () => removeConn(`${c.from_id}-${c.to_id}`),
    },
  })), [design]);
  const { getInternalNode, getViewport, fitView, screenToFlowPosition } = useReactFlow();
  const dropAt = useRef({}); // 從托盤拖進來的落點（流程圖座標）
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);

  const [ready, setReady] = useState(false);
  const [runId, setRunId] = useState(0); // 改變即重新開始
  const [paused, setPaused] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [banner, setBanner] = useState(null); // {message, rules, meteor}
  const [ui, setUi] = useState(null); // 4Hz 更新的 TickResult
  const [err, setErr] = useState('');

  const ctl = useRef({ paused: true, speed: 1 });
  useEffect(() => { ctl.current = { paused, speed }; }, [paused, speed]);
  // 暫停時點請求球看詳細資訊；dotsRef 是主迴圈裡的球（含上一幀畫面座標 sx/sy）
  const dotsRef = useRef([]);
  const pickedRef = useRef(null);
  const [picked, setPicked] = useState(null);
  const pick = (d) => { pickedRef.current = d; setPicked(d); };
  useEffect(() => { if (!paused) pick(null); }, [paused]);
  const pickDot = (e) => {
    if (!paused) return;
    const r = wrapRef.current.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = 10 * 10;
    for (const d of dotsRef.current) {
      if (d.sx === undefined) continue;
      const d2 = (d.sx - x) ** 2 + (d.sy - y) ** 2;
      if (d2 < bd) { bd = d2; best = d; }
    }
    if (best) e.stopPropagation(); // 點到球就不要選到底下的元件
    pick(best);
  };

  // 節點跟著架構增減，保留玩家拖過的位置
  useEffect(() => {
    const noLB = !levelInfo?.components.includes('LOAD_BALANCER'); // 本關沒有 LB 就不留那一排空位
    setNodes((prev) => design.components.map((c) => {
      const old = prev.find((n) => n.id === c.id);
      if (old) return old;
      const [x, y] = TYPE_POS[c.type], n = parts.find((pt) => pt.id === c.id)?.n ?? 1;
      return { id: c.id, type: 'glyph', dragHandle: '.node-drag', deletable: c.id !== 'u', data: {},
        position: dropAt.current[c.id] ?? { x: x + (n - 1) * 190, y: y - (c.id !== 'u' && noLB ? 200 : 0) } };
    }));
  }, [design, parts, setNodes, levelInfo]);

  // 組件增減時重新取景，避免新組件跑出畫面
  useEffect(() => {
    const id = setTimeout(() => fitView({ padding: 0.2, maxZoom: 1.8, duration: 300 }), 50);
    return () => clearTimeout(id);
  }, [nodes.length, fitView]);

  // 把引擎狀態（負載、台數、規格）掛到節點上
  const liveNodes = useMemo(() => {
    return nodes.map((n) => {
      const stat = ui?.nodes?.find((x) => x.id === n.id);
      const pt = parts.find((x) => x.id === n.id), type = pt?.type ?? 'TRAFFIC_SOURCE';
      const many = pt && parts.filter((x) => x.type === type).length > 1;
      return {
        ...n, data: {
          stat, type, size: pt?.size, sizes: SIZE_TABLE[type], label: TYPE_LABEL[type] + (many ? ` ${pt.n}` : ''),
          onSize: (k) => setSize(n.id, k), onRemove: () => removePart(n.id),
          instances: stat?.instances, latest: ui?.code, profiles: ui?.profile_def ?? [],
          onDeploy: (idx) => setErr(window.goSimDeploy(n.id, JSON.stringify(idx)) ?? ''),
        },
      };
    });
  }, [nodes, ui, parts]);

  // 載入引擎與關卡
  useEffect(() => {
    loadLevels().then((all) => {
      const lv = all.find((l) => l.id === LEVEL_ID);
      if (!lv) { setErr(`找不到關卡 ${LEVEL_ID}`); return; }
      setLevels(all);
      setLevelInfo(lv);
      setReady(true);
    }).catch((e) => setErr(`WASM 載入失敗：${e}`));
  }, []);

  const designRef = useRef(design);
  const live = useRef({}); // 給主迴圈讀最新的前端架構（迴圈閉包拿不到最新 state）
  live.current = { parts, conns, nodes };
  const saved = useRef(null); // 最近的存檔點 {title, parts, conns, nodes, seq}
  const resume = useRef(false); // true = 重開迴圈時從存檔點繼續，而不是整章重來
  const [toast, setToast] = useState('');

  // 主迴圈：引擎 tick + 圓點模擬 + 繪圖
  useEffect(() => {
    if (!ready) return;
    if (resume.current) resume.current = false; // 引擎已經在 restoreCheckpoint 回到存檔點
    else {
      const startErr = window.goSimStart(LEVEL_ID, JSON.stringify(designRef.current), Math.floor(Math.random() * 2 ** 31)); // 種子：經典題每場事件不同
      if (startErr) { setErr(startErr); return; }
    }
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const ro = new ResizeObserver(() => {
      const r = wrapRef.current.getBoundingClientRect();
      canvas.width = r.width * devicePixelRatio;
      canvas.height = r.height * devicePixelRatio;
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
    });
    ro.observe(wrapRef.current);

    let dots = [];
    const spawnAcc = {};
    let res = null;
    let last = performance.now();
    let lastUi = 0;
    let raf;
    let over = false;

    // 節點在流程圖座標中的位置：中心、左右半寬、半高、頂部（漏斗出口）；物理在這個座標系算，畫面縮放平移不影響
    const world = (id) => {
      const a = anchorOf(getInternalNode(id));
      return a && { ...a, rim: a.p.y + a.g.seat, neck: a.p.y + BASE_Y - FUNNEL.neck, out: a.p.y + BASE_Y };
    };
    // 兩節點間的管線（不分方向）與它的曲線
    const pipeOf = (x, y) => {
      const c = designRef.current.connections.find((e) => (e.from_id === x && e.to_id === y) || (e.from_id === y && e.to_id === x));
      const a = c && world(c.from_id), b = c && world(c.to_id);
      return a && b ? { c, ...pipeGeom(a, b, c.bend), b } : null;
    };
    // 請求從管線進到節點的門口：管線末端，以及往外的方向（排隊的球堆在這裡）
    const doorOf = (from, to) => {
      const g = pipeOf(from, to);
      if (!g) return undefined;
      const len = Math.hypot(g.p2.x - g.b.x, g.p2.y - g.b.y) || 1;
      return { x: g.p2.x, y: g.p2.y, nx: (g.p2.x - g.b.x) / len, ny: (g.p2.y - g.b.y) / len };
    };
    const dropProb = (node) => {
      const ns = res.nodes.find((n) => n.id === node);
      return ns && ns.in_rps > 0 ? ns.drop_rps / ns.in_rps : 0;
    };

    // 請求只帶「內容」（profile：路徑、讀寫），不帶目的地。
    // 流程：抵達節點門口 →（可能被拒）→ 排隊 → 進入節點處理 → 由「這個節點」依自己的連線規則決定下一站。
    const arrive = (d, node) => {
      if (d.returning) { Object.assign(d, { state: 'inside', at: node, t: 0, dur: RETURN_INSIDE_SEC }); return; }
      d.path.push(node); // 只用於回應沿原路折返，不影響去程決策
      if (Math.random() < dropProb(node)) { Object.assign(d, { state: 'dead', at: node, t: 0 }); return; }
      const ns = res.nodes.find((n) => n.id === node);
      const queueSec = ns?.capacity ? ns.backlog / ns.capacity : 0;
      const serviceSec = Math.max(0, (ns?.latency_ms ?? 0) / 1000 - queueSec);
      Object.assign(d, { state: 'queue', at: node, t: 0, wait: queueSec, dur: Math.max(MIN_INSIDE_SEC, serviceSec) });
    };

    // 節點的路由決策：請求已經在節點裡面了，節點看它的內容，依出線流量比例送出，或在此完成（例如快取命中）
    const route = (d) => {
      const node = d.at;
      const outs = res.edges.filter((e) => e.from === node && e.profile === d.profile);
      const outSum = outs.reduce((a, e) => a + e.rps, 0);
      const inP = node === 'u' ? res.profiles[d.profile]?.offered_rps ?? 0
        : res.edges.filter((e) => e.to === node && e.profile === d.profile).reduce((a, e) => a + e.rps, 0);
      const pass = inP * (1 - dropProb(node));
      const pForward = outSum === 0 ? 0 : pass > 0 ? Math.min(1, outSum / pass) : 1;
      if (Math.random() < pForward) {
        let r = Math.random() * outSum;
        const e = outs.find((x) => (r -= x.rps) <= 0) ?? outs[outs.length - 1];
        Object.assign(d, { state: 'hop', from: node, to: e.to, t: 0 });
      } else if (node === 'u') {
        Object.assign(d, { state: 'dead', at: node, t: 0 }); // 沒有任何東西接住請求
      } else {
        d.returning = true; // 拿到資料，沿原路折返
        d.path.pop();
        Object.assign(d, { state: 'hop', from: node, to: d.path[d.path.length - 1], t: 0 });
      }
    };

    // 回應穿過節點後繼續往回走
    const passBack = (d) => {
      d.path.pop();
      if (!d.path.length) d.state = 'done';
      else Object.assign(d, { state: 'hop', from: d.at, to: d.path[d.path.length - 1], t: 0 });
    };

    // 物理：只有「掉落中、排隊中、被丟棄」的球有實體；管線裡的球照引擎時間移動，不參與碰撞
    // 入口節點：重力 + 往漏斗中心拉，落在機身頂上堆成小山；其他節點：被拉向左側入口擠成一團，不能穿進機身
    const physics = (dt) => {
      const W = {};
      const at = (id) => (W[id] ??= world(id));
      const solid = [];
      for (const d of dots) {
        const node = d.state === 'fall' ? d.to : d.at;
        if (d.state !== 'fall' && d.state !== 'queue' && d.state !== 'dead') { d.x = undefined; continue; }
        const w = at(node);
        if (!w) continue;
        if (d.x === undefined) Object.assign(d, { x: d.door?.x ?? w.x, y: d.door?.y ?? w.y, vx: 0, vy: 0 }); // 從管線進門：出現在管線末端
        if (d.state === 'dead' && !d.kicked) Object.assign(d, { kicked: true, vx: (d.jitter - 0.5) * 360, vy: -220 - d.jitter * 120 });
        d.entry = node === 'u';
        d.w = w;
        if (d.state !== 'dead') solid.push(d);
      }
      const steps = Math.min(10, Math.ceil(dt / PHYS_STEP)), h = dt / steps, D = BALL_R * 2;
      for (let s = 0; s < steps; s++) {
        for (const d of dots) {
          if (d.x === undefined || !d.w) continue;
          const w = d.w;
          let ax = 0, ay = GRAVITY;
          if (d.state === 'dead') { /* 只受重力，彈飛出去 */ }
          else if (d.entry) ax = (w.x - d.x) * 40 - d.vx * 12;
          else { const dr = d.door ?? { x: w.x - w.rx, y: w.y, nx: -1, ny: 0 }; ax = (dr.x + dr.nx * 12 - d.x) * 40 - d.vx * 10; ay = (dr.y + dr.ny * 12 - d.y) * 40 - d.vy * 10; }
          d.vx += ax * h; d.vy += ay * h;
          d.x += d.vx * h; d.y += d.vy * h;
          if (d.state === 'dead') continue;
          if (d.entry) { // 漏斗是實體：進了口就被錐壁導向中間，從出口一顆顆落下；到出口就進管線
            const floor = w.out - BALL_R;
            if (d.y > w.rim) {
              const half = d.y < w.neck ? FUNNEL.rimHalf - ((FUNNEL.rimHalf - FUNNEL.neckHalf) * (d.y - w.rim)) / (w.neck - w.rim) : FUNNEL.neckHalf;
              const lim = Math.max(0, half - BALL_R - 1), dx = d.x - w.x;
              if (Math.abs(dx) > lim) { d.x = w.x + Math.sign(dx) * lim; d.vx *= -0.2; }
            }
            if (d.y > floor) {
              d.y = floor; d.vy = 0; d.vx = 0;
              if (d.state === 'fall') d.landed = true;
            }
          } else { // 元件外緣是實體：球不能擠進元件裡
            const ex = (d.x - w.x) / (w.rx + BALL_R), ey = (d.y - w.y) / (w.ry + BALL_R), e2 = ex * ex + ey * ey;
            if (e2 < 1 && e2 > 0) { const k = 1 / Math.sqrt(e2); d.x = w.x + (d.x - w.x) * k; d.y = w.y + (d.y - w.y) * k; d.vx *= 0.5; d.vy *= 0.5; }
          }
        }
        if (solid.length > PHYS_MAX) continue;
        // 碰撞：空間雜湊格子，只比對鄰近格子裡的球
        const grid = new Map();
        const key = (cx, cy) => cx * 65536 + cy;
        for (const d of solid) {
          const k = key(Math.floor(d.x / D), Math.floor(d.y / D));
          const cell = grid.get(k);
          if (cell) cell.push(d); else grid.set(k, [d]);
        }
        for (const a of solid) {
          const cx = Math.floor(a.x / D), cy = Math.floor(a.y / D);
          for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
            for (const b of grid.get(key(cx + ox, cy + oy)) ?? []) {
              if (b === a || b.x < a.x || (b.x === a.x && b.y <= a.y)) continue; // 每對只算一次
              const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
              if (d2 >= D * D || d2 === 0) continue;
              const dist = Math.sqrt(d2), push = (D - dist) / 2, nx = dx / dist, ny = dy / dist;
              a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
              const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny; // 互相靠近的速度抵銷掉，不會越擠越彈
              if (rv < 0) { a.vx += rv * nx / 2; a.vy += rv * ny / 2; b.vx -= rv * nx / 2; b.vy -= rv * ny / 2; }
              if (a.state === 'fall' && b.state === 'queue' && a.w === b.w) a.landed = true; // 落在球堆上也算到了
              if (b.state === 'fall' && a.state === 'queue' && a.w === b.w) b.landed = true;
            }
          }
        }
      }
    };

    const tick = (now) => {
      const dtReal = Math.min((now - last) / 1000, 0.1);
      last = now;
      const { paused: isPaused, speed: spd } = ctl.current;
      const dt = isPaused || over ? 0 : dtReal * spd;

      if (dt > 0 || !res) {
        res = JSON.parse(window.goSimTick(dt));
        if (res.error) { setErr(res.error); return; }
        for (const ev of res.fired ?? []) {
          setBanner({ message: ev.message, rules: (ev.add ?? []).map((r) => r.text), meteor: !!(ev.meteor || ev.fault), at: performance.now() });
        }
        if (res.checkpoint) {
          saved.current = { title: res.checkpoint, ...live.current, seq: seq.current };
          if (res.t > 0) setToast(`已存檔：${res.checkpoint}`);
        }
        if (res.status !== 'running') { over = true; if (res.status === 'won') saveStars(LEVEL_ID, res.stars); setUi(res); }
      }

      if (dt > 0) {
        // 1. 生成：1 點 = scale 次請求（畫面點數超過上限才 > 1）
        const totalRps = Object.values(res.profiles).reduce((a, p) => a + p.offered_rps, 0);
        res.scale = Math.max(1, Math.ceil((totalRps * 3) / MAX_DOTS));
        for (const p of res.profile_def ?? []) {
          spawnAcc[p.id] = (spawnAcc[p.id] ?? 0) + (res.profiles[p.id].offered_rps * dt) / res.scale;
          while (spawnAcc[p.id] >= 1) {
            spawnAcc[p.id] -= 1;
            const vp = getViewport(); // 從畫面上方隨機位置落下，目標是入口漏斗
            dots.push({
              profile: p.id, born: res.t, color: colorOf(p), dimColor: dim(colorOf(p)), path: ['u'], returning: false, jitter: Math.random(), at: 'u', to: 'u', t: 0,
              state: 'fall', x: (Math.random() * canvas.clientWidth - vp.x) / vp.zoom, y: (-10 - vp.y) / vp.zoom, vx: 0, vy: 0,
            });
          }
        }
        // 2. 推進每顆點
        for (const d of dots) {
          d.t += dt;
          if (d.state === 'fall' && (d.landed || d.t > 3)) route(d); // 落到漏斗出口：入口依連線把它送出去，之後每一站都由節點決定
          else if (d.state === 'queue' && d.t >= d.wait) Object.assign(d, { state: 'inside', t: 0 });
          else if (d.state === 'inside' && d.t >= d.dur) d.returning ? passBack(d) : route(d);
          else if (d.state === 'hop' && d.t >= (d.returning ? RETURN_HOP_SEC : HOP_SEC)) {
            if (d.to === 'u') d.state = 'done'; // 回到使用者手上
            else { if (!d.returning) d.door = doorOf(d.from, d.to); arrive(d, d.to); }
          }
        }
        dots = dots.filter((d) => d.state !== 'done' && !(d.state === 'dead' && d.t > 0.9));
        dotsRef.current = dots;
        physics(dt);
      }

      // 3. 繪圖：每顆請求是一顆油墨球，同顏色同透明度批次畫成一個 path，數萬顆也撐得住
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const vp = getViewport(), zoom = vp.zoom, rad = BALL_R * zoom;
      const pipes = {}; // 本幀每條管線的曲線（流程圖座標），同一條只算一次
      const batches = {};
      for (const d of dots) {
        d.sx = undefined;
        let x, y, alpha = d.returning ? 0.4 : 0.95, color = d.color;
        if (d.state === 'fall' || d.state === 'queue' || d.state === 'dead') { // 物理球：流程圖座標轉畫面座標
          if (d.x === undefined) continue;
          x = d.x * zoom + vp.x;
          y = d.y * zoom + vp.y;
          if (d.state === 'dead') { alpha = Math.max(0, 1 - d.t / 0.9); color = d.dimColor; } // 被丟棄：變成黯淡色彈飛、淡出
        } else if (d.state === 'hop') { // 沿管線曲線走；回應走同一條管線的反方向
          const key = d.from < d.to ? `${d.from}|${d.to}` : `${d.to}|${d.from}`;
          const g = key in pipes ? pipes[key] : (pipes[key] = pipeOf(d.from, d.to));
          if (!g) continue;
          const k = Math.min(1, d.t / (d.returning ? RETURN_HOP_SEC : HOP_SEC));
          const pt = bezier(g.p0, g.p1, g.p2, g.c.from_id === d.from ? k : 1 - k);
          x = pt.x * zoom + vp.x;
          y = pt.y * zoom + vp.y + (d.jitter - 0.5) * 4 * zoom;
        } else if (d.state === 'inside') {
          continue; // 在機器裡處理中：看不到，負載由狀態燈與負載條表示
        } else continue;
        d.sx = x; d.sy = y;
        const key = `${color}|${alpha.toFixed(1)}`;
        (batches[key] ??= []).push(x, y);
      }
      // 實心色球
      for (const [key, pts] of Object.entries(batches)) {
        const [color, alpha] = key.split('|');
        ctx.globalAlpha = +alpha;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i += 2) { ctx.moveTo(pts[i] + rad, pts[i + 1]); ctx.arc(pts[i], pts[i + 1], rad, 0, Math.PI * 2); }
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const pk = pickedRef.current; // 被點選的球加一圈外框
      if (pk?.sx !== undefined) {
        ctx.strokeStyle = INK; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(pk.sx, pk.sy, rad + 4, 0, Math.PI * 2); ctx.stroke();
      }

      if (now - lastUi > 250) { lastUi = now; setUi({ ...res, dots: dots.length }); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [ready, runId, getInternalNode, getViewport]);

  // 架構變更 → 告訴引擎（放在主迴圈之後，確保關卡已開始）
  useEffect(() => {
    designRef.current = design;
    if (ready && window.goSimSetDesign) setErr(window.goSimSetDesign(JSON.stringify(design)) ?? '');
  }, [design, ready]);

  // 教學說明：第一次進來自動打開，之後從「說明」按鈕打開
  const [help, setHelp] = useState(() => !localStorage.getItem('sdg-help-seen'));
  const closeHelp = () => { localStorage.setItem('sdg-help-seen', '1'); setHelp(false); };
  useEffect(() => { // 遊戲進行中，事件橫幅 6 秒後自己收起；暫停時保留
    if (!banner || paused) return;
    const id = setTimeout(() => setBanner(null), 6000);
    return () => clearTimeout(id);
  }, [banner, paused]);
  useEffect(() => { // 存檔提示 2.5 秒後收起
    if (!toast) return;
    const id = setTimeout(() => setToast(''), 2500);
    return () => clearTimeout(id);
  }, [toast]);
  const restart = () => { saved.current = null; setBanner(null); setUi(null); setPaused(true); setRunId((n) => n + 1); };
  // 回到存檔點：引擎與前端架構都回到那一刻，暫停讓玩家先想好怎麼改
  const restoreCheckpoint = () => {
    const sv = saved.current;
    setErr(window.goSimRestore() ?? '');
    seq.current = sv.seq;
    setParts(sv.parts);
    setConns(sv.conns);
    setNodes(sv.nodes);
    resume.current = true;
    setBanner(null); setUi(null); setPaused(true); setRunId((n) => n + 1);
  };
  const cps = levelInfo?.checkpoints ?? [];
  const stageIdx = cps.reduce((i, c, k) => ((ui?.t ?? 0) >= c.at_sec ? k : i), 0);
  const btn = { padding: '6px 12px', background: CARD, color: INK, border: `1px solid ${LINE}`, borderRadius: 8, cursor: 'pointer', fontFamily: FONT, fontSize: 13 };
  const primary = { ...btn, background: HI, border: `1px solid ${HI}`, color: BG, fontWeight: 600 };
  const seg = (on) => ({ ...btn, borderRadius: 0, marginLeft: -1, boxShadow: 'none', background: on ? INK : CARD, color: on ? BG : INK, border: `1px solid ${on ? INK : LINE}` });
  const caption = { fontSize: 11, color: MUTED, letterSpacing: 1 };
  const stat = (label, value, color) => (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 1 }}>
      <span style={caption}>{label}</span>
      <span style={{ fontFamily: MONO, fontSize: 13, color }}>{value}</span>
    </span>
  );
  const divider = <span style={{ width: 1, alignSelf: 'stretch', background: LINE }} />;
  const over = ui && ui.status !== 'running';
  useEffect(() => { // 空白鍵暫停／繼續（輸入框裡打字不算）
    const onKey = (e) => {
      if (e.code !== 'Space' || e.repeat || over || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      e.preventDefault(); // 也擋掉焦點按鈕被空白鍵觸發，避免切兩次
      setPaused((p) => !p); setBanner(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [over]);
  const dropPart = (e) => {
    const pt = PARTS.find((x) => x.type === e.dataTransfer.getData('application/sdg-part'));
    if (!pt) return;
    const f = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addPart(pt, { x: f.x - NODE_W / 2, y: f.y - BASE_Y + 30 }); // 游標對準圖形中央
  };
  const campaign = levels.filter((l) => l.mode === 'campaign'), at = campaign.findIndex((l) => l.id === LEVEL_ID);
  const next = at >= 0 ? campaign[at + 1] : undefined; // 經典題沒有下一關
  const leaveGame = (e) => { if (!over && (ui?.t ?? 0) > 0 && !window.confirm('離開後這一場的進度不會保留，要回首頁嗎？')) e.preventDefault(); };
  const okCount = (ui?.rules ?? []).filter((r) => r.ok).length;

  return (
    <div style={{ height: '100vh', width: '100vw', display: 'flex', flexDirection: 'column', background: BG, color: INK, fontFamily: FONT, fontSize: 14 }}>
      <div style={{ padding: '14px 20px 10px', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', borderBottom: `1px solid ${LINE}` }}>
        <a href="./" onClick={leaveGame} style={{ ...btn, textDecoration: 'none' }}>← 首頁</a>
        <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: 0.5 }}>{levelInfo?.title ?? '載入中…'}</span>
        {cps.length > 0 && <span style={{ fontSize: 14, color: INK }}>{cps[stageIdx].title}<span style={{ color: MUTED }}> · {stageIdx + 1}/{cps.length}</span></span>}
        {levelInfo && (
          <span title={cps.map((c) => `${Math.floor(c.at_sec / 60)}:${String(c.at_sec % 60).padStart(2, '0')} ${c.title}`).join('\n')}
            style={{ position: 'relative', width: 180, height: 6, borderRadius: 3, background: LINE }}>
            <span style={{ position: 'absolute', inset: 0, width: `${Math.min(1, (ui?.t ?? 0) / levelInfo.duration_sec) * 100}%`, borderRadius: 3, background: HI }} />
            {cps.slice(1).map((c) => <span key={c.title} style={{ position: 'absolute', left: `${(c.at_sec / levelInfo.duration_sec) * 100}%`, top: -3, width: 2, height: 12, background: INK }} />)}
          </span>
        )}
        <span style={{ fontFamily: MONO, fontSize: 13, color: MUTED }}>{Math.floor((ui?.t ?? 0) / 60)}:{String(Math.floor((ui?.t ?? 0) % 60)).padStart(2, '0')} / {Math.floor((levelInfo?.duration_sec ?? 0) / 60)}:{String((levelInfo?.duration_sec ?? 0) % 60).padStart(2, '0')}</span>
        <span style={{ flex: 1 }} />
        <button style={paused ? primary : btn} disabled={over} onClick={() => { setPaused((p) => !p); setBanner(null); }}>{paused ? ((ui?.t ?? 0) > 0 ? '▶ 繼續' : '▶ 開始') : '❚❚ 暫停'}</button>
        <span style={{ display: 'inline-flex', marginLeft: 1 }}>
          {[1, 2, 4].map((v) => <button key={v} style={{ ...seg(speed === v), fontFamily: MONO }} onClick={() => setSpeed(v)}>{v}×</button>)}
        </span>
        <button style={btn} onClick={restart} title="從頭開始">↺ 重來</button>
        <button style={btn} onClick={() => setHelp(true)}>說明</button>
      </div>
      <div style={{ padding: '10px 20px', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', borderBottom: `1px solid ${LINE}` }}>
        {(ui?.profile_def ?? []).map((p) => { // 花錢請工程師升級某類請求的程式碼；買了要部署到伺服器才生效
          const cur = tierOf(ui.code, p.id), next = NEXT_TIER[cur];
          return (
            <button key={p.id} style={btn} disabled={!next || over}
              title={next ? `請${TIERS[next].name}重寫「${p.name}」：處理更快，買完要部署` : '已是最好的程式碼'}
              onClick={() => setErr(window.goSimBuyCode(p.id, next) ?? '')}>
              重寫「{p.name}」<span style={{ fontFamily: MONO, color: MUTED }}> {TIERS[cur].short}{next ? `→${TIERS[next].short} $${TIERS[next].price - TIERS[cur].price}` : ' ✓'}</span>
            </button>
          );
        })}
      </div>
      <div style={{ padding: '10px 20px', display: 'flex', gap: 22, alignItems: 'flex-end', flexWrap: 'wrap', borderBottom: `1px solid ${LINE}`, background: PANEL }}>
        {(ui?.profile_def ?? []).map((p) => {
          const s = ui.profiles[p.id];
          return (
            <span key={p.id} style={{ display: 'inline-flex', gap: 14, alignItems: 'flex-end' }}>
              <span style={{ alignSelf: 'center', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                <span style={{ width: 9, height: 9, borderRadius: 5, background: colorOf(p) }} />{p.name}<span style={{ fontFamily: MONO, fontSize: 11, color: colorOf(p) }}>{p.method} {p.path}</span>
              </span>
              {stat('完成', `${s.done_rps.toFixed(1)}/s`)}
              {stat('丟棄', `${s.drop_rps.toFixed(1)}/s`, s.drop_rps > 0.01 ? ACCENT : undefined)}
              {stat('延遲', `${s.avg_latency_ms.toFixed(0)}ms`)}
            </span>
          );
        })}
        {ui && divider}
        {ui && stat('滿意度', `${(ui.satisfaction * 100).toFixed(0)}%`, ui.satisfaction > 0.95 ? OK : ui.satisfaction > 0.7 ? WARN : ACCENT)}
        {ui && stat('人潮', `${ui.growth_rps >= 0 ? '+' : ''}${ui.growth_rps.toFixed(2)}/s`)}
        {stat('成本', `$${ui?.cost_per_sec?.toFixed(2) ?? '0.00'}/s`)}
        {stat('已花', `$${ui?.spent?.toFixed(1) ?? '0'}`)}
        <span style={{ flex: 1 }} />
        {ui?.meteor && <span style={{ ...caption, color: BG, background: ACCENT, padding: '3px 8px', borderRadius: 4, letterSpacing: 0.5 }}>流量暴增中</span>}
        <span style={caption}>{ui?.dots ?? 0} 顆球 · 1 顆 = {ui?.scale ?? 1} 個請求</span>
      </div>
      {err && <div style={{ padding: '8px 20px', color: ACCENT, borderBottom: `1px solid ${LINE}` }}>⚠ {err}</div>}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <div ref={wrapRef} onPointerDownCapture={pickDot} onDragOver={(e) => { if (e.dataTransfer.types.includes('application/sdg-part')) e.preventDefault(); }} onDrop={dropPart}
          style={{ flex: 1, position: 'relative', margin: 14, border: `1px solid ${LINE}`, borderRadius: 10, background: BG, overflow: 'hidden' }}>
          <ReactFlow nodes={liveNodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={handleNodesChange}
            onConnect={onConnect} connectOnClick={false} connectionRadius={100} connectionMode="loose" onEdgeDoubleClick={(_, e) => removeConn(e.id)} connectionLineStyle={{ stroke: INK, strokeWidth: 2, strokeDasharray: '4 4' }} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1.8 }} proOptions={{ hideAttribution: true }}>
            <Background color="#e2e2dd" gap={24} size={1.2} />
          </ReactFlow>
          {levelInfo && <Tray parts={PARTS.filter((pt) => has(pt.type))} placed={parts} onAdd={(pt) => addPart(pt)} />}
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
          {picked && paused && <DotInfo d={picked} t={ui?.t ?? 0} profile={ui?.profile_def?.find((p) => p.id === picked.profile)}
            name={(id) => liveNodes.find((n) => n.id === id)?.data.label ?? id} onClose={() => pick(null)} />}
          {banner && !over && (
            <div style={{ position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', width: 'min(520px, 90%)', padding: '14px 18px', borderRadius: 8, background: CARD, border: `1px solid ${LINE}`, borderLeft: `3px solid ${HI}`, boxShadow: '0 4px 16px rgba(0,0,0,0.06)', pointerEvents: 'none' }}> {/* 不擋住底下的元件，只有 × 可點 */}
              <div style={{ ...caption, marginBottom: 6 }}>{banner.meteor ? '突發事件' : '事件'} · {(ui?.t ?? 0).toFixed(0)}s</div>
              <div style={{ fontSize: 15, lineHeight: 1.7 }}>{banner.message}</div>
              {banner.rules.map((r) => <div key={r} style={{ marginTop: 6, fontSize: 13 }}><span style={{ color: HI }}>新需求</span>{' '}{r}</div>)}
              <button aria-label="關閉" style={{ pointerEvents: 'auto', position: 'absolute', top: 6, right: 8, border: 'none', background: 'none', color: MUTED, cursor: 'pointer', fontSize: 16 }} onClick={() => setBanner(null)}>×</button>
            </div>
          )}
          {!over && ui?.upcoming?.length > 0 && ( // 預告：事件前倒數，讓玩家有時間準備
            <div style={{ position: 'absolute', left: 16, bottom: 16, width: 'min(360px, 60%)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {ui.upcoming.map((u) => (
                <div key={u.forecast} style={{ padding: '10px 14px', borderRadius: 8, background: CARD, border: `1px solid ${LINE}`, borderLeft: `3px solid ${WARN}`, boxShadow: '0 4px 16px rgba(0,0,0,0.06)' }}>
                  <div style={{ ...caption, display: 'flex', justifyContent: 'space-between' }}><span>預告</span><span style={{ fontFamily: MONO, color: INK }}>{Math.ceil(u.in_sec)} 秒後</span></div>
                  <div style={{ fontSize: 13, lineHeight: 1.6, marginTop: 4 }}>{u.forecast}</div>
                </div>
              ))}
            </div>
          )}
          {toast && <div style={{ position: 'absolute', top: 16, right: 16, padding: '6px 12px', borderRadius: 16, background: INK, color: BG, fontSize: 12, fontWeight: 600 }}>✓ {toast}</div>}
          {help && <Help components={levelInfo?.components ?? []} onClose={closeHelp} />}
          {over && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(246,246,244,0.85)' }}>
              <div style={{ padding: '24px 32px', borderRadius: 10, background: CARD, border: `1px solid ${LINE}`, boxShadow: '0 8px 24px rgba(0,0,0,0.08)', textAlign: 'center', minWidth: 300, maxWidth: 420 }}>
                <div style={caption}>結果</div>
                <div style={{ fontSize: 26, fontWeight: 700, margin: '6px 0', color: ui.status === 'won' ? INK : ACCENT }}>{ui.status === 'won' ? '過關' : '失敗'}</div>
                {ui.status === 'won' && <div style={{ fontSize: 26, letterSpacing: 4, color: HI }}>{'★'.repeat(ui.stars)}<span style={{ color: LINE }}>{'★'.repeat(3 - ui.stars)}</span></div>}
                <div style={{ margin: '10px 0 16px', color: MUTED, fontSize: 13 }}>{ui.status === 'won' ? `總花費 $${ui.spent.toFixed(1)}（≤ $${levelInfo.star_cost}）· 整場滿意度 ${(ui.overall_sat * 100).toFixed(1)}%（≥ ${Math.round(levelInfo.star_sat * 100)}%）` : ui.fail_reason}</div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                  {ui.status === 'failed' && saved.current && <button style={primary} onClick={restoreCheckpoint}>↩ 回到存檔點：{saved.current.title}</button>}
                  <button style={(ui.status === 'won' && next) || (ui.status === 'failed' && saved.current) ? btn : primary} onClick={restart}>↺ {cps.length ? '整章重來' : '再玩一次'}</button>
                  {ui.status === 'won' && next && <a href={`?level=${next.id}`} style={{ ...primary, textDecoration: 'none' }}>下一關：{next.title} →</a>}
                  {ui.status === 'won' && !next && <a href="./" style={{ ...btn, textDecoration: 'none' }}>回首頁</a>}
                </div>
              </div>
            </div>
          )}
        </div>
        <div style={{ width: 300, borderLeft: `1px solid ${LINE}`, padding: '16px 16px', overflowY: 'auto', background: PANEL }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <b style={{ fontSize: 15 }}>需求</b>
            <span style={{ fontFamily: MONO, fontSize: 12, color: MUTED }}>{okCount} / {ui?.rules?.length ?? 0} 達成</span>
          </div>
          {(ui?.rules ?? []).map((r) => (
            <div key={r.id} style={{ margin: '10px 0', padding: '10px 12px', borderRadius: 8, border: `1px solid ${r.ok ? LINE : ACCENT}`, background: CARD }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                <span style={{ width: 7, height: 7, borderRadius: 4, flexShrink: 0, background: r.ok ? OK : ACCENT }} />{r.text}
              </div>
              <div style={{ fontFamily: MONO, color: MUTED, fontSize: 11, marginTop: 4, paddingLeft: 15 }}>{r.detail}</div>
              {!r.ok && (
                <div style={{ marginTop: 8, paddingLeft: 15 }}>
                  <div style={{ height: 3, borderRadius: 2, background: LINE, overflow: 'hidden' }}>
                    <div style={{ width: `${(r.grace_left / (levelInfo?.grace_sec || 1)) * 100}%`, height: '100%', background: ACCENT }} />
                  </div>
                  <div style={{ fontSize: 11, color: ACCENT, marginTop: 3 }}>{r.grace_left.toFixed(0)} 秒內沒修好就失敗</div>
                </div>
              )}
            </div>
          ))}
          {levelInfo && (() => { // 三顆星各自獨立：過關、省錢、整場滿意度
            const spent = ui?.spent ?? 0, sat = ui?.overall_sat ?? 1;
            const stars = [
              ['過關', ui?.status === 'failed' ? '失敗' : ui?.status === 'won' ? '達成' : '進行中', ui?.status !== 'failed', ui?.status === 'failed'],
              [`總花費 ≤ $${levelInfo.star_cost}`, `$${spent.toFixed(1)}`, spent <= levelInfo.star_cost, spent > levelInfo.star_cost], // 花掉就回不來，劃掉
              [`整場滿意度 ≥ ${Math.round(levelInfo.star_sat * 100)}%`, `${(sat * 100).toFixed(1)}%`, sat >= levelInfo.star_sat, false],
            ];
            return (
              <div style={{ marginTop: 18 }}>
                <b style={{ fontSize: 15 }}>評分</b>
                {stars.map(([text, now, ok, lost]) => (
                  <div key={text} style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8, fontSize: 13, color: ok ? INK : MUTED }}>
                    <span style={{ fontSize: 15, color: ok ? HI : LINE }}>★</span>
                    <span style={{ flex: 1, textDecoration: lost ? 'line-through' : 'none' }}>{text}</span>
                    <span style={{ fontFamily: MONO, fontSize: 12, color: ok ? MUTED : ACCENT }}>{now}</span>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}

export default function DotsPrototype() {
  return <ReactFlowProvider><Inner /></ReactFlowProvider>;
}
