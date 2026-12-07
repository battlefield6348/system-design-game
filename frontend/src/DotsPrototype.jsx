// v2 遊戲畫面（預設首頁，舊畫面用 ?legacy）：Go 引擎 (goSim*) 計算流量，每顆圓點 = 一次請求。規格見 DESIGN_V2.md。
import { useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Background, EdgeLabelRenderer, Handle, Position, useNodesState, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const LEVEL_ID = new URLSearchParams(location.search).get('level') ?? 'blog'; // 關卡規劃見 LEVELS.md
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
const NODE_POS = {
  u: { x: -240, y: 130, label: '入口' },
  lb: { x: 0, y: 130, label: '負載平衡器' },
  s: { x: 260, y: 130, label: '網頁伺服器' },
  c: { x: 540, y: 0, label: '快取' },
  db: { x: 800, y: 260, label: '資料庫' },
};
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
    DATABASE: { w: 66, h: 60 },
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

function Glyph({ type, g, led }) {
  const d = outline(type, g), c = TYPE_COLOR[type] ?? TYPE_COLOR.TRAFFIC_SOURCE;
  return (
    <g>
      <path d={d} fill={c.fill} stroke={INK} strokeWidth="1.75" strokeLinejoin="round" />
      <Details type={type} g={g} led={led} />
    </g>
  );
}

function GlyphNode({ id, data }) {
  const p = NODE_POS[id];
  const s = data.stat;
  const load = loadOf(s);
  const g = geo(data.type, data.size);
  const down = data.instances?.length > 0 && data.instances.every((m) => m.deploy_left > 0);
  const handle = { opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, top: g.cy };
  const led = down ? CARD : s?.in_rps ? loadColor(load) : CARD;
  return (
    <div style={{ width: NODE_W, display: 'flex', flexDirection: 'column', alignItems: 'center', fontFamily: FONT, color: INK }}>
      <svg width={NODE_W} height={BASE_Y + 4} style={{ overflow: 'visible', opacity: down ? 0.4 : 1 }}>
        <Glyph type={data.type} g={g} led={led} />
        {data.count > 1 && <text x={NODE_W / 2 + g.hw + 8} y={g.seat + 10} fontFamily={MONO} fontSize="14" fontWeight="700" fill={INK}>×{data.count}</text>}
      </svg>
      <span style={{ fontFamily: MONO, fontSize: 9, fontWeight: 700, letterSpacing: 1.5, color: '#fff', background: (TYPE_COLOR[data.type] ?? TYPE_COLOR.TRAFFIC_SOURCE).tag, padding: '1px 7px', borderRadius: 3, marginTop: 6 }}>{TYPE_TAG[data.type] ?? data.type}</span>
      <span style={{ fontSize: 12, fontWeight: 600, marginTop: 4 }}>{p.label}{data.size && <span style={{ color: MUTED, fontWeight: 400 }}> · {data.size}</span>}</span>
      <span style={{ fontFamily: MONO, fontSize: 11, marginTop: 2, color: down ? MUTED : s?.drop_rps > 0.01 ? ACCENT : MUTED }}>
        {down ? '重啟中…' : id === 'u' ? `${(s?.in_rps ?? 0).toFixed(1)} req/s` : s ? (s.drop_rps > 0.01 ? `丟 ${s.drop_rps.toFixed(1)}/s` : `${Math.round(load * 100)}% · ${s.latency_ms.toFixed(0)}ms`) : '—'}
      </span>
      {id !== 'u' && <span style={{ width: 64, height: 6, marginTop: 4, border: `1px solid ${LINE}`, borderRadius: 3, overflow: 'hidden', background: CARD }}>
        <span style={{ display: 'block', width: `${load * 100}%`, height: '100%', background: loadColor(load), transition: 'width 0.25s' }} />
      </span>}
      {data.instances?.length > 0 && <Machines data={data} />}
      <Handle type="target" position={Position.Left} style={{ ...handle, left: NODE_W / 2 - g.hw }} />
      <Handle type="source" position={Position.Right} style={{ ...handle, right: NODE_W / 2 - g.hw }} />
    </div>
  );
}
const nodeTypes = { glyph: GlyphNode };

// 管線：淡藍墨的寬帶 + 中間一條虛線（像輸送帶），球沿著它滾
function PipeEdge({ sourceX, sourceY, targetX, targetY, label }) {
  const d = `M${sourceX},${sourceY} L${targetX},${targetY}`;
  return (
    <>
      <path d={d} fill="none" stroke="#e6e6e1" strokeWidth={12} strokeLinecap="round" />
      <path d={d} fill="none" stroke="#c9c9c2" strokeWidth={1} strokeDasharray="3 5" />
      {label && (
        <EdgeLabelRenderer>
          <div style={{ position: 'absolute', transform: `translate(-50%, -50%) translate(${(sourceX + targetX) / 2}px, ${(sourceY + targetY) / 2 - 18}px)`, fontFamily: FONT, fontSize: 11, fontWeight: 600, color: MUTED, padding: '0 6px', background: CARD, border: `1px solid ${LINE}`, borderRadius: 4 }}>{label}</div>
        </EdgeLabelRenderer>
      )}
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
// 多台伺服器且本關開放負載平衡器時，流量先進 LB 再分給伺服器
function buildDesign(a, withLB) {
  const comps = [
    { id: 'u', type: 'TRAFFIC_SOURCE' },
    { id: 's', type: 'WEB_SERVER', properties: { instances: a.servers, size: a.size } },
  ];
  const conns = [];
  if (withLB) {
    comps.push({ id: 'lb', type: 'LOAD_BALANCER' });
    conns.push({ from_id: 'u', to_id: 'lb' }, { from_id: 'lb', to_id: 's' });
  } else conns.push({ from_id: 'u', to_id: 's' });
  if (a.cache) comps.push({ id: 'c', type: 'CACHE' });
  if (a.db) comps.push({ id: 'db', type: 'DATABASE', properties: { instances: a.dbs } });
  if (a.cache && a.db) conns.push({ from_id: 's', to_id: 'c', traffic_type: 'read' }, { from_id: 's', to_id: 'db', traffic_type: 'write' }, { from_id: 'c', to_id: 'db' });
  else if (a.cache) conns.push({ from_id: 's', to_id: 'c', traffic_type: 'read' });
  else if (a.db) conns.push({ from_id: 's', to_id: 'db' });
  return { id: 'proto', components: comps, connections: conns };
}

function Inner() {
  const [arch, setArch] = useState({ servers: 1, size: 'S', cache: false, db: false, dbs: 1 });
  const [levelInfo, setLevelInfo] = useState(null);
  const has = (type) => levelInfo?.components.includes(type); // 只顯示本關開放的組件
  const withLB = !!levelInfo?.components.includes('LOAD_BALANCER') && arch.servers > 1;
  const design = useMemo(() => buildDesign(arch, withLB), [arch, withLB]);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const edges = useMemo(() => design.connections.map((c) => ({
    id: `${c.from_id}-${c.to_id}`, source: c.from_id, target: c.to_id, type: 'pipe',
    label: c.traffic_type && (c.traffic_type === 'read' ? '讀' : '寫'),
  })), [design]);
  const { getInternalNode, getViewport, fitView } = useReactFlow();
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

  // 節點跟著架構增減，保留玩家拖過的位置
  useEffect(() => {
    setNodes((prev) => design.components.map((c) => prev.find((n) => n.id === c.id) ?? {
      id: c.id, type: 'glyph', position: { x: NODE_POS[c.id].x, y: NODE_POS[c.id].y }, data: {},
    }));
  }, [design, setNodes]);

  // 組件增減時重新取景，避免新組件跑出畫面
  useEffect(() => {
    const id = setTimeout(() => fitView({ padding: 0.3, maxZoom: 1.8, duration: 300 }), 50);
    return () => clearTimeout(id);
  }, [nodes.length, fitView]);

  // 把引擎狀態（負載、台數、規格）掛到節點上
  const liveNodes = useMemo(() => {
    return nodes.map((n) => {
      const stat = ui?.nodes?.find((x) => x.id === n.id);
      const count = n.id === 's' ? arch.servers : n.id === 'db' ? arch.dbs : 1;
      return {
        ...n, data: {
          stat, count, type: design.components.find((c) => c.id === n.id)?.type, size: n.id === 's' ? arch.size : null,
          instances: stat?.instances, latest: ui?.code, profiles: ui?.profile_def ?? [],
          onDeploy: (idx) => setErr(window.goSimDeploy(n.id, JSON.stringify(idx)) ?? ''),
        },
      };
    });
  }, [nodes, ui, arch, design]);

  // 載入 WASM（與 App.jsx 相同方式）
  useEffect(() => {
    const go = new window.Go();
    WebAssembly.instantiateStreaming(fetch('main.wasm'), go.importObject).then((r) => {
      go.run(r.instance);
      setLevelInfo(JSON.parse(window.goListLevels()).find((l) => l.id === LEVEL_ID));
      setReady(true);
    }).catch((e) => setErr(`WASM 載入失敗：${e}`));
  }, []);

  const designRef = useRef(design);

  // 主迴圈：引擎 tick + 圓點模擬 + 繪圖
  useEffect(() => {
    if (!ready) return;
    const startErr = window.goSimStart(LEVEL_ID, JSON.stringify(designRef.current));
    if (startErr) { setErr(startErr); return; }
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
      const n = getInternalNode(id);
      if (!n) return null;
      const p = n.internals.positionAbsolute, g = geo(n.data?.type, n.data?.size);
      return { x: p.x + NODE_W / 2, y: p.y + g.cy, hw: g.hw, hh: g.h / 2, rim: p.y + g.seat, neck: p.y + BASE_Y - FUNNEL.neck, out: p.y + BASE_Y };
    };
    // 同上，換成畫面座標（畫管線上的球用）
    const center = (id) => {
      const w = world(id);
      if (!w) return null;
      const vp = getViewport();
      return { x: w.x * vp.zoom + vp.x, y: w.y * vp.zoom + vp.y, hw: w.hw * vp.zoom };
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
        if (d.x === undefined) Object.assign(d, { x: w.x - w.hw - BALL_R, y: w.y, vx: 0, vy: 0 }); // 從管線進門：出現在左側入口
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
          else { ax = (w.x - w.hw - 14 - d.x) * 40 - d.vx * 10; ay = (w.y - d.y) * 40 - d.vy * 10; }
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
          } else if (d.x > w.x - w.hw - BALL_R && Math.abs(d.y - w.y) < w.hh) { d.x = w.x - w.hw - BALL_R; d.vx = Math.min(0, d.vx); }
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
          setBanner({ message: ev.message, rules: (ev.add ?? []).map((r) => r.text), meteor: !!ev.meteor });
          if (ev.pause) { ctl.current.paused = true; setPaused(true); }
        }
        if (res.status !== 'running') { over = true; setUi(res); }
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
              profile: p.id, color: colorOf(p), dimColor: dim(colorOf(p)), path: ['u'], returning: false, jitter: Math.random(), at: 'u', to: 'u', t: 0,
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
            else arrive(d, d.to);
          }
        }
        dots = dots.filter((d) => d.state !== 'done' && !(d.state === 'dead' && d.t > 0.9));
        physics(dt);
      }

      // 3. 繪圖：每顆請求是一顆油墨球，同顏色同透明度批次畫成一個 path，數萬顆也撐得住
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const vp = getViewport(), zoom = vp.zoom, rad = BALL_R * zoom;
      const centers = {};
      for (const n of res.nodes) centers[n.id] = center(n.id);
      const batches = {};
      for (const d of dots) {
        let x, y, alpha = d.returning ? 0.4 : 0.95, color = d.color;
        if (d.state === 'fall' || d.state === 'queue' || d.state === 'dead') { // 物理球：流程圖座標轉畫面座標
          if (d.x === undefined) continue;
          x = d.x * zoom + vp.x;
          y = d.y * zoom + vp.y;
          if (d.state === 'dead') { alpha = Math.max(0, 1 - d.t / 0.9); color = d.dimColor; } // 被丟棄：變成黯淡色彈飛、淡出
        } else if (d.state === 'hop') {
          const a = centers[d.from], b = centers[d.to];
          if (!a || !b) continue;
          const k = Math.min(1, d.t / (d.returning ? RETURN_HOP_SEC : HOP_SEC));
          const ax = a.x + (d.returning ? -a.hw : a.hw), bx = b.x + (d.returning ? b.hw : -b.hw);
          x = ax + (bx - ax) * k;
          y = a.y + (b.y - a.y) * k + (d.jitter - 0.5) * 4 * zoom;
        } else if (d.state === 'inside') {
          continue; // 在機器裡處理中：看不到，負載由狀態燈與負載條表示
        } else continue;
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

  const restart = () => { setBanner(null); setUi(null); setPaused(true); setRunId((n) => n + 1); };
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
  const set = (patch) => setArch((a) => ({ ...a, ...patch }));
  const over = ui && ui.status !== 'running';
  const stepper = (label, value, onDec, onInc) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
      <span style={caption}>{label}</span>
      <button style={{ ...btn, padding: '2px 8px' }} onClick={onDec}>−</button>
      <span style={{ fontFamily: MONO }}>{value}</span>
      <button style={{ ...btn, padding: '2px 8px' }} onClick={onInc}>+</button>
    </span>
  );
  const toggle = (label, on, onChange) => (
    <button style={{ ...btn, background: on ? INK : CARD, color: on ? BG : INK, border: `1px solid ${on ? INK : LINE}` }} onClick={() => onChange(!on)}>{on ? '✓' : '+'} {label}</button>
  );
  const okCount = (ui?.rules ?? []).filter((r) => r.ok).length;

  return (
    <div style={{ height: '100vh', width: '100vw', display: 'flex', flexDirection: 'column', background: BG, color: INK, fontFamily: FONT, fontSize: 14 }}>
      <div style={{ padding: '14px 20px 10px', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', borderBottom: `1px solid ${LINE}` }}>
        <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: 0.5 }}>{levelInfo?.title ?? '載入中…'}</span>
        <span style={{ fontFamily: MONO, fontSize: 13, color: MUTED }}>{(ui?.t ?? 0).toFixed(0)} / {levelInfo?.duration_sec ?? '-'} s</span>
        <span style={{ flex: 1 }} />
        <button style={paused ? primary : btn} disabled={over} onClick={() => { setPaused((p) => !p); setBanner(null); }}>{paused ? '▶ 繼續' : '❚❚ 暫停'}</button>
        <span style={{ display: 'inline-flex', marginLeft: 1 }}>
          {[1, 2, 4].map((v) => <button key={v} style={{ ...seg(speed === v), fontFamily: MONO }} onClick={() => setSpeed(v)}>{v}×</button>)}
        </span>
        <button style={btn} onClick={restart}>↺ 重來</button>
      </div>
      <div style={{ padding: '10px 20px', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', borderBottom: `1px solid ${LINE}` }}>
        {has('WEB_SERVER') && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span style={caption}>機器規格</span>
            <span style={{ display: 'inline-flex', marginLeft: 1 }}>
              {Object.entries(SIZES).map(([k, v]) => ( // 換規格：上線前免費，之後要停機
                <button key={k} style={seg(arch.size === k)} disabled={over}
                  title={`每秒 ${v.qps} 個請求，$${v.cost.toFixed(2)}/秒；遊戲開始後換規格要停機`} onClick={() => set({ size: k })}>
                  <b>{k}</b> <span style={{ fontFamily: MONO, fontSize: 11, opacity: 0.75 }}>{v.qps}/s ${v.cost.toFixed(2)}</span>
                </button>
              ))}
            </span>
          </span>
        )}
        {has('LOAD_BALANCER') && stepper('台數', arch.servers, () => set({ servers: Math.max(1, arch.servers - 1) }), () => set({ servers: arch.servers + 1 }))}
        {has('CACHE') && toggle('快取', arch.cache, (v) => set({ cache: v }))}
        {has('DATABASE') && toggle('資料庫', arch.db, (v) => set({ db: v }))}
        {arch.db && stepper('資料庫台數', arch.dbs, () => set({ dbs: Math.max(1, arch.dbs - 1) }), () => set({ dbs: arch.dbs + 1 }))}
        {(ui?.profile_def ?? []).length > 0 && divider}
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
        <div ref={wrapRef} style={{ flex: 1, position: 'relative', margin: 14, border: `1px solid ${LINE}`, borderRadius: 10, background: BG, overflow: 'hidden' }}>
          <ReactFlow nodes={liveNodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange} fitView fitViewOptions={{ padding: 0.3, maxZoom: 1.8 }} proOptions={{ hideAttribution: true }}>
            <Background color="#e2e2dd" gap={24} size={1.2} />
          </ReactFlow>
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
          {banner && !over && (
            <div style={{ position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', width: 'min(520px, 90%)', padding: '14px 18px', borderRadius: 8, background: CARD, border: `1px solid ${LINE}`, borderLeft: `3px solid ${HI}`, boxShadow: '0 4px 16px rgba(0,0,0,0.06)' }}>
              <div style={{ ...caption, marginBottom: 6 }}>{banner.meteor ? '突發事件' : '事件'} · {(ui?.t ?? 0).toFixed(0)}s</div>
              <div style={{ fontSize: 15, lineHeight: 1.7 }}>{banner.message}</div>
              {banner.rules.map((r) => <div key={r} style={{ marginTop: 6, fontSize: 13 }}><span style={{ color: HI }}>新需求</span>{' '}{r}</div>)}
              <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                {paused ? <span style={{ ...caption, letterSpacing: 0 }}>調整好架構後按「▶ 繼續」</span>
                  : <button style={btn} onClick={() => setBanner(null)}>知道了</button>}
              </div>
            </div>
          )}
          {over && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(246,246,244,0.85)' }}>
              <div style={{ padding: '24px 32px', borderRadius: 10, background: CARD, border: `1px solid ${LINE}`, boxShadow: '0 8px 24px rgba(0,0,0,0.08)', textAlign: 'center', minWidth: 300, maxWidth: 420 }}>
                <div style={caption}>結果</div>
                <div style={{ fontSize: 26, fontWeight: 700, margin: '6px 0', color: ui.status === 'won' ? INK : ACCENT }}>{ui.status === 'won' ? '過關' : '失敗'}</div>
                {ui.status === 'won' && <div style={{ fontSize: 26, letterSpacing: 4, color: HI }}>{'★'.repeat(ui.stars)}<span style={{ color: LINE }}>{'★'.repeat(3 - ui.stars)}</span></div>}
                <div style={{ margin: '10px 0 16px', color: MUTED, fontSize: 13 }}>{ui.status === 'won' ? `總花費 $${ui.spent.toFixed(1)}` : ui.fail_reason}</div>
                <button style={primary} onClick={restart}>↺ 再玩一次</button>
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
        </div>
      </div>
    </div>
  );
}

export default function DotsPrototype() {
  return <ReactFlowProvider><Inner /></ReactFlowProvider>;
}
