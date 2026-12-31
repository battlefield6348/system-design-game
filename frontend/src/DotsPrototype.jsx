// v2 遊戲畫面（?level=<id>；首頁見 Home.jsx，舊畫面用 ?legacy）：Go 引擎 (goSim*) 計算流量，每顆圓點 = 一次請求。規格見 DESIGN_V2.md。
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Background, EdgeLabelRenderer, Handle, Position, useInternalNode, useNodesState, useReactFlow, useUpdateNodeInternals } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { loadLevels, saveStars } from './game';
import { Glyph, Garden } from './Glyph';
import { BG, PANEL, CARD, INK, LINE, MUTED, HI, STAR, ACCENT, OK, WARN, FONT, MONO, SHADOW, TYPE_COLOR, NODE_W, CY, geo } from './theme';
import './game.css';

const LEVEL_ID = new URLSearchParams(location.search).get('level'); // 關卡規劃見 LEVELS.md
const MAX_DOTS = 20000; // 超過才合併成「1 點 = N 請求」
const HOP_SEC = 0.25; // 圓點在線上移動的模擬秒數（純視覺）
const RETURN_HOP_SEC = 0.15;
const MIN_INSIDE_SEC = 0.2; // 在節點內處理的最短顯示時間（純視覺，讓「進入節點」看得見）
const RETURN_INSIDE_SEC = 0.1;

const TYPE_LABEL = { TRAFFIC_SOURCE: '使用者', LOAD_BALANCER: '負載平衡器', WEB_SERVER: '伺服器', CACHE: '快取', DATABASE: '資料庫', CDN: 'CDN', OBJECT_STORAGE: '物件儲存', MESSAGE_QUEUE: '佇列', WORKER: 'Worker', API_GATEWAY: '限流閘道', ID_GENERATOR: '發號器', EXTERNAL_API: '外部服務' };
// 預設擺位：流向由左到右，本關沒有的元件不留空欄；同類第 n 台上下交錯排開
const COLUMNS = [['TRAFFIC_SOURCE'], ['CDN', 'API_GATEWAY'], ['LOAD_BALANCER'], ['WEB_SERVER'], ['CACHE', 'OBJECT_STORAGE', 'MESSAGE_QUEUE', 'ID_GENERATOR'], ['DATABASE', 'WORKER'], ['EXTERNAL_API']];
const TYPE_Y = { CACHE: -110, OBJECT_STORAGE: 190, MESSAGE_QUEUE: 390, WORKER: 200, API_GATEWAY: 200, ID_GENERATOR: -300, EXTERNAL_API: 200 };
const BACKGROUND = ['MESSAGE_QUEUE', 'WORKER']; // 處理背景工作的元件，只往下排，不和上面的資料庫、快取搶位置
const rowOf = (type, n) => (TYPE_Y[type] ?? 0) + (BACKGROUND.includes(type) ? (n - 1) * 190 : Math.ceil((n - 1) / 2) * 200 * (n % 2 ? 1 : -1));
const columnOf = (type, open) => COLUMNS.filter((c) => c.some((t) => open.includes(t))).findIndex((c) => c.includes(type));
// 請求球顏色依 HTTP 方法（色相沿用業界慣例：GET 藍、POST 綠、PUT 橘、PATCH 青、DELETE 紅）
const METHOD_COLOR = { GET: '#5b8df0', POST: '#3fae7c', PUT: '#ef9a45', PATCH: '#36b0ba', DELETE: '#e96763' };
const colorOf = (p) => (p.query ? '#8d8a99' : p.async ? '#b0793f' : p.static && !p.write ? '#a07be0' : METHOD_COLOR[p.method] ?? MUTED); // 圖片、影片另外用紫色，和一般讀取分開
const BALL_R = 6; // 球半徑（流程圖座標）
const LOST = ACCENT; // 被丟棄的球
const GRAVITY = 900;
const PHYS_MAX = 1500; // 同時做碰撞的球超過這個數量就不算碰撞，維持效能
const PHYS_STEP = 1 / 120;
const MAX_WAITING = 300; // 佇列門口最多畫幾顆球；實際數量看元件下方的「排隊」

// 塞車狀態：滿載（處理不完）→ 排隊（積壓中）→ 塞滿（開始丟棄）。節點本身變色＋閃框，排隊的球蓋住也看得出塞在哪
function jamOf(type, s) {
  if (!s || type === 'TRAFFIC_SOURCE') return null;
  const q = s.max_queue ? Math.min(1, s.backlog / s.max_queue) : 0;
  if (type === 'MESSAGE_QUEUE' && !s.capacity && s.backlog >= 1) return { level: 'drop', q: 1, color: ACCENT, label: `沒人處理 · 排隊 ${Math.round(s.backlog)}` };
  if (s.drop_rps > 0.01) return { level: 'drop', q: 1, color: ACCENT, label: `塞滿 · 丟 ${s.drop_rps.toFixed(1)}/s` };
  if (s.backlog >= 1) return { level: 'queue', q, color: q > 0.6 ? ACCENT : WARN, label: `排隊 ${Math.round(s.backlog)}` };
  if (s.capacity && s.in_rps / s.capacity > 0.95) return { level: 'full', q: 0, color: WARN, label: '滿載' };
  return null;
}

// 元件托盤：卡片拖進畫布放在想要的位置，或點一下放到預設位置；同一種可以放很多台
// 暫停時點選請求球顯示的小卡：這顆請求是什麼、現在在哪、走過哪些地方
function DotInfo({ d, t, profile, name, onClose }) {
  const where = {
    queue: `在 ${name(d.at)} 門口排隊${d.wait > d.t ? `，還要等 ${(d.wait - d.t).toFixed(1)}s` : ''}`,
    inside: d.at === 'u' ? '正要送出' : `在 ${name(d.at)} 裡處理中`,
    hop: d.returning ? `帶著回應從 ${name(d.from)} 回到 ${name(d.to)}` : `從 ${name(d.from)} 送往 ${name(d.to)}`,
    dead: d.at === 'u' ? '沒有元件接住，被丟掉了' : `在 ${name(d.at)} 被丟掉了`,
  }[d.state];
  return (
    <div style={{ position: 'absolute', left: Math.max(8, (d.sx ?? 0) + 14), top: Math.max(8, (d.sy ?? 0) - 10), width: 230, padding: '10px 12px', borderRadius: 14, background: CARD, borderLeft: `4px solid ${d.color}`, boxShadow: SHADOW, zIndex: 7, fontSize: 13, lineHeight: 1.7 }}>
      <button aria-label="關閉" onClick={onClose} style={{ position: 'absolute', top: 4, right: 6, border: 'none', background: 'none', color: MUTED, cursor: 'pointer', fontSize: 15 }}>×</button>
      <div style={{ fontWeight: 600 }}>{profile?.name ?? d.profile}</div>
      {profile && <div style={{ color: MUTED, fontFamily: 'monospace' }}>{profile.method} {profile.path}</div>}
      <div>{where}</div>
      <div style={{ color: MUTED }}>路線：{d.path.map(name).join(' → ')}</div>
      <div style={{ color: MUTED }}>已經過 {Math.max(0, t - d.born).toFixed(1)}s</div>
    </div>
  );
}

const PARTS = [
  { type: 'WEB_SERVER', prefix: 's', name: '伺服器', price: 0.02 },
  { type: 'LOAD_BALANCER', prefix: 'lb', name: '負載平衡器', price: 0.02 },
  { type: 'CACHE', prefix: 'c', name: '快取', price: 0.03 },
  { type: 'DATABASE', prefix: 'db', name: '資料庫', price: 0.032 },
  { type: 'CDN', prefix: 'cdn', name: 'CDN', price: 0.12 },
  { type: 'OBJECT_STORAGE', prefix: 'o', name: '物件儲存', price: 0.03 },
  { type: 'MESSAGE_QUEUE', prefix: 'q', name: '佇列', price: 0.03 },
  { type: 'WORKER', prefix: 'w', name: 'Worker', price: 0.02 },
  { type: 'API_GATEWAY', prefix: 'g', name: '限流閘道', price: 0.03 },
  { type: 'ID_GENERATOR', prefix: 'id', name: '發號器', price: 0.02 },
  { type: 'EXTERNAL_API', prefix: 'x', name: '外部服務', price: 0.05 },
];
// 資料庫只能放一組；要更多台就點它加複本、分片（levelInfo.cluster 才開放）
const isFull = (type, placed) => type === 'DATABASE' && placed.some((x) => x.type === type);
function Tray({ parts, placed, onAdd }) {
  return (
    <div className="pill dock">
      {parts.map((pt) => {
        const g = geo(pt.type, 'M'), n = placed.filter((x) => x.type === pt.type).length, full = isFull(pt.type, placed);
        return (
          <button key={pt.type} className="part-card" draggable={!full} disabled={full} onClick={() => onAdd(pt)}
            onDragStart={(e) => { e.dataTransfer.setData('application/sdg-part', pt.type); e.dataTransfer.effectAllowed = 'copy'; }}
            title={full ? '只能放一組資料庫' : '拖進畫布放置，或點一下放到預設位置'}>
            {n > 0 && <span style={{ position: 'absolute', top: 0, right: 8, minWidth: 20, height: 20, borderRadius: 10, background: INK, color: '#fff', fontSize: 11, fontWeight: 700, display: 'grid', placeItems: 'center' }}>{n}</span>}
            <svg width="58" height="50" viewBox={`${NODE_W / 2 - g.w / 2 - 6} ${CY - g.h / 2 - 6} ${g.w + 12} ${g.h + 16}`}>
              <Glyph type={pt.type} g={g} size="M" flat />
            </svg>
            <span style={{ fontSize: 13, fontWeight: 600 }}>{pt.name}</span>
            <span style={{ fontSize: 11, color: MUTED }}>${pt.price}/s 起</span>
          </button>
        );
      })}
    </div>
  );
}

const FAULT_LABEL = { crash: '當機', slow_db: '變慢', cache_flush: '快取回填中', cdn_down: '失效', db_crash: '主機當機', worker_crash: '當機', id_gen_crash: '當機', ext_slow: '變慢' };
const CLUSTER = [['shards', '分片', 1, 8, '資料拆到幾片，讀寫都分散；熱門資料仍擠在同一片。改分片要搬資料，會停機'], ['replicas', '複本', 0, 5, '每片多幾份拷貝，分擔讀取，主機掛了能接手；寫入不會變快，忙碌時會讀到舊資料']]; // 上限與 cluster.go 同步
function GlyphNode({ id, data, selected }) {
  const s = data.stat;
  const load = loadOf(s);
  const g = geo(data.type, data.size);
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => updateNodeInternals(id), [id, g.w, g.h, updateNodeInternals]); // 換規格後接點位置變了，要請 React Flow 重新量測
  const dead = s?.fault === 'crash' || s?.fault === 'worker_crash' || s?.fault === 'id_gen_crash' || (s?.fault === 'db_crash' && !data.replicas && !(data.shards > 1));
  const copies = (data.shards ?? 1) * (1 + (data.replicas ?? 0));
  const down = (data.instances?.length > 0 && data.instances.every((m) => m.deploy_left > 0)) || s?.down_left > 0 || dead;
  // 拉管線：直接從機器圖形拖到別的元件身上放開（整個圖形就是出口）；移動元件改拖下方標籤
  const out = { left: NODE_W / 2, top: CY, right: 'auto', transform: 'translate(-50%, -50%)', width: g.w + 12, height: g.h + 12, minWidth: 0, minHeight: 0, borderRadius: 18, background: 'transparent', border: 'none' };
  const into = { left: NODE_W / 2, top: CY, right: 'auto', transform: 'translate(-50%, -50%)', width: 1, height: 1, minWidth: 0, minHeight: 0, opacity: 0 };
  const jam = down ? null : jamOf(data.type, s);
  const state = dead ? 'dead' : down ? 'boot' : jam?.color === ACCENT ? 'jam' : jam || s?.fault ? 'warn' : undefined;
  const tag = s?.fault ? [ACCENT, `${FAULT_LABEL[s.fault]} ${Math.ceil(s.fault_left)}s`] : jam && [jam.color === WARN ? '#8f6410' : jam.color, jam.label];
  return (
    <div style={{ width: NODE_W, display: 'flex', flexDirection: 'column', alignItems: 'center', fontFamily: FONT, color: INK }}>
      <svg width={NODE_W} height={CY + g.h / 2 + 14} style={{ overflow: 'visible' }}>
        <Glyph type={data.type} g={g} size={data.size} state={state} copies={copies} />
      </svg>
      <div className="node-drag" title="拖曳移動" style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, cursor: 'grab', padding: '4px 14px 6px', borderRadius: 16, background: CARD, boxShadow: '0 2px 8px rgba(120, 95, 60, 0.16)' }}>
        <span style={{ fontSize: 15, fontWeight: 600 }}>{data.label}{(data.size || data.ttl) && <span style={{ color: MUTED, fontWeight: 400 }}> · {data.size ?? `存${TTLS[data.ttl].name}`}</span>}{copies > 1 && <span style={{ color: MUTED, fontWeight: 400 }}> · {data.shards > 1 && `${data.shards} 片`}{data.replicas > 0 && ` 複本 ${data.replicas}`}</span>}</span>
        <span style={{ fontSize: 13, color: !down && s?.drop_rps > 0.01 ? ACCENT : MUTED }}>
          {down ? (dead ? '停止服務' : s?.down_left > 0 ? `重啟中 ${Math.ceil(s.down_left)}s` : '重啟中…') : id === 'u' ? `每秒 ${(s?.in_rps ?? 0).toFixed(0)} 個請求` : s ? `${Math.round(load * 100)}% · ${s.latency_ms.toFixed(0)}ms` : '尚未開始'}
        </span>
        {id !== 'u' && <span style={{ width: 64, height: 5, borderRadius: 3, overflow: 'hidden', background: LINE }}>
          <span style={{ display: 'block', width: `${load * 100}%`, height: '100%', borderRadius: 3, background: loadColor(load), transition: 'width 0.25s' }} />
        </span>}
      </div>
      {tag && <span style={{ marginTop: 4, padding: '1px 10px', borderRadius: 10, background: tag[0], color: '#fff', fontSize: 13, fontWeight: 700 }}>{tag[1]}</span>}
      {data.instances?.some((m) => m.deploy_left > 0 || Object.keys(m.code ?? {}).length || !sameCode(m.code, data.latest)) && <Machines data={data} />}
      {selected && id !== 'u' && ( // 點一下元件：換規格（上線前免費，之後要停機）或移除
        <div className="nodrag" style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', maxWidth: 200, gap: 4, alignItems: 'center', padding: 5, background: CARD, borderRadius: 14, boxShadow: SHADOW }}>
          {data.sizes && Object.entries(data.sizes).map(([k, v]) => (
            <button key={k} onClick={() => data.onSize(k)} title={`每秒 ${v.qps} 個請求，$${v.cost.toFixed(2)}/秒；遊戲開始後換規格要停機`}
              style={{ padding: '4px 9px', borderRadius: 9, border: 'none', cursor: 'pointer', fontFamily: MONO, fontSize: 11, fontWeight: 700, background: data.size === k ? INK : PANEL, color: data.size === k ? BG : INK }}>{k}</button>
          ))}
          {data.ttl && Object.entries(TTLS).map(([k, v]) => (
            <button key={k} onClick={() => data.onTtl(k)} aria-pressed={data.ttl === k} title={`內容保存 ${v.sec} 秒，命中率約 ${v.hit}%；保存越久，更新後讀到舊內容的時間越長`}
              style={{ padding: '4px 9px', borderRadius: 9, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: data.ttl === k ? INK : PANEL, color: data.ttl === k ? BG : INK }}>{v.name}</button>
          ))}
          {data.batch && Object.entries(BATCHES).map(([n, name]) => (
            <button key={n} onClick={() => data.onBatch(+n)} aria-pressed={data.batch === +n} title={+n > 1 ? `伺服器一次領 ${n} 個號碼慢慢用，發號器短暫當機也撐得住；號碼不會照時間連續` : '每個請求都來領一次號碼；發號器當機就做不了'}
              style={{ padding: '4px 9px', borderRadius: 9, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: data.batch === +n ? INK : PANEL, color: data.batch === +n ? BG : INK }}>{name}</button>
          ))}
          {data.shards !== undefined && CLUSTER.map(([key, name, min, max, tip]) => (
            <span key={key} title={tip} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', padding: '0 4px', fontSize: 12 }}>{name}
              {[-1, 1].map((step) => <button key={step} aria-label={`${name}${step > 0 ? '加' : '減'}一`} disabled={step > 0 ? data[key] >= max : data[key] <= min} onClick={() => data.onCluster({ [key]: data[key] + step })}
                style={{ order: step, width: 22, height: 24, borderRadius: 8, border: 'none', cursor: 'pointer', fontWeight: 700, background: PANEL, color: INK }}>{step > 0 ? '+' : '−'}</button>)}
              <b style={{ minWidth: 12, textAlign: 'center' }}>{data[key]}</b>
            </span>
          ))}
          <button onClick={data.onRemove} title="移除（連到它的管線會一起刪掉）" style={{ padding: '4px 9px', borderRadius: 9, border: 'none', cursor: 'pointer', fontSize: 12, background: PANEL, color: ACCENT }}>✕</button>
        </div>
      )}
      {id !== 'u' && <Handle type="target" position={Position.Left} style={into} />}
      <Handle type="source" position={Position.Right} className="pipe-grip" style={out} title="拖到另一個元件，拉出管線" />
    </div>
  );
}
const nodeTypes = { glyph: GlyphNode };
const FIT = { padding: { top: '80px', right: '300px', bottom: '190px', left: '245px' }, maxZoom: 1.3 }; // 避開四周的浮動面板；底部多留一段給最下面那排元件的選單

// 管線：半透明的彩色曲線，球沿著它滾；顏色看它接了誰
// 點標籤切換這條管線放行哪些請求（全部 → 讀 → 寫）；雙擊管線刪除
const TRAFFIC_LABEL = { '': '全部', read: '讀', write: '寫' };
const NEXT_TRAFFIC = { '': 'read', read: 'write', write: '' };
// 管線是三次貝茲曲線 [起點, 控制點, 控制點, 終點]
const bezier = ([a, b, c, d], t) => {
  const u = 1 - t, at = (k) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
  return { x: at('x'), y: at('y') };
};
function anchorOf(n) {
  if (!n) return null;
  const p = n.internals.positionAbsolute, g = geo(n.data?.type, n.data?.size);
  return { x: p.x + NODE_W / 2, y: p.y + CY, rx: g.w / 2 + 6, ry: g.h / 2 + 6 };
}
const edgePoint = (a, toward) => {
  const dx = toward.x - a.x, dy = toward.y - a.y, k = 1 / (Math.sqrt((dx / a.rx) ** 2 + (dy / a.ry) ** 2) || 1);
  return { x: a.x + dx * k, y: a.y + dy * k };
};
// 左右有空間：從側邊水平接出，拉成 S 曲線；上下疊放：從元件外緣直接連過去。
// bend = 玩家把曲線中點拖離原位的位移（流程圖座標）；中點位移是控制點位移的 3/4
function pipeGeom(a, b, bend) {
  const dir = Math.sign(b.x - a.x) || 1, side = Math.abs(b.x - a.x) > a.rx + b.rx + 30;
  const p0 = side ? { x: a.x + dir * a.rx, y: a.y } : edgePoint(a, b), p3 = side ? { x: b.x - dir * b.rx, y: b.y } : edgePoint(b, a);
  const kx = (p3.x - p0.x) / (side ? 2 : 3), ky = side ? 0 : (p3.y - p0.y) / 3;
  const ox = ((bend?.x ?? 0) * 4) / 3, oy = ((bend?.y ?? 0) * 4) / 3;
  return { pts: [p0, { x: p0.x + kx + ox, y: p0.y + ky + oy }, { x: p3.x - kx + ox, y: p3.y - ky + oy }, p3], mid: { x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2 } };
}
function PipeEdge({ source, target, data }) {
  const { screenToFlowPosition } = useReactFlow();
  const from = useInternalNode(source), to = useInternalNode(target);
  const a = anchorOf(from), b = anchorOf(to);
  // 標籤平常收起，免得壓到節點文字；滑到管線上才出現（離開稍等一下，讓游標移得到標籤上）
  const [hover, setHover] = useState(false);
  const leave = useRef(0);
  const enter = () => { clearTimeout(leave.current); setHover(true); };
  const exit = () => { leave.current = setTimeout(() => setHover(false), 300); };
  if (!a || !b) return null;
  const { pts, mid } = pipeGeom(a, b, data.bend);
  const { x: px, y: py } = bezier(pts, 0.5); // 拖曳點（曲線中點）
  const q0 = bezier(pts, 0.49), q1 = bezier(pts, 0.51), angle = (Math.atan2(q1.y - q0.y, q1.x - q0.x) * 180) / Math.PI;
  const [p0, c1, c2, p3] = pts, d = `M${p0.x},${p0.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${p3.x},${p3.y}`;
  const color = (TYPE_COLOR[to.data?.type === 'CACHE' ? 'CACHE' : from.data?.type] ?? TYPE_COLOR.TRAFFIC_SOURCE).face;
  // 拖曳中點把管線拉彎（讓曲線中點跟著游標）；雙擊中點恢復直線
  const startBend = (e) => {
    e.stopPropagation();
    const move = (ev) => {
      const f = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      data.onBend({ x: f.x - mid.x, y: f.y - mid.y });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const at = (x, y) => ({ position: 'absolute', pointerEvents: 'all', transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` });
  return (
    <>
      <path d={d} fill="none" stroke="transparent" strokeWidth={22} style={{ pointerEvents: 'stroke' }} onPointerEnter={enter} onPointerLeave={exit} />
      <path d={d} fill="none" stroke={color} strokeOpacity={hover ? 0.6 : 0.4} strokeWidth={16} strokeLinecap="round" />
      <path d={d} fill="none" stroke="#fff" strokeOpacity={0.35} strokeWidth={6} strokeLinecap="round" />
      <path d="M-8,-6 L-2,0 L-8,6 M2,-6 L8,0 L2,6" transform={`translate(${px} ${py}) rotate(${angle})`} fill="none" stroke="#fff" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      <EdgeLabelRenderer>
        <div className="nodrag nopan" title="拖曳調整曲線；雙擊恢復直線" onPointerDown={startBend} onPointerEnter={enter} onPointerLeave={exit} onDoubleClick={(e) => { e.stopPropagation(); data.onBend(null); }}
          style={{ ...at(px, py), width: 18, height: 18, borderRadius: 9, boxSizing: 'border-box', background: CARD, border: `3px solid ${color}`, opacity: hover ? 1 : 0, cursor: 'grab' }} />
        {(hover || data.traffic) && <span className="nodrag nopan" onPointerEnter={enter} onPointerLeave={exit} style={{ ...at(px, py - 24), zIndex: hover ? 10 : 0, display: 'inline-flex', fontFamily: FONT, fontSize: 11, fontWeight: 600, background: CARD, borderRadius: 10, boxShadow: SHADOW, overflow: 'hidden' }}>
          <button title={data.jobs ? '點一下切換：只放行哪一種工作' : '點一下切換：全部 → 讀 → 寫'} onClick={data.onCycle}
            style={{ cursor: 'pointer', font: 'inherit', color: data.traffic ? INK : MUTED, padding: '3px 9px', background: 'none', border: 'none' }}>
            {data.jobs?.find((j) => j.path === data.traffic)?.name ?? TRAFFIC_LABEL[data.traffic]}
          </button>
          {hover && <button title="刪除這條管線" onClick={data.onRemove}
            style={{ cursor: 'pointer', font: 'inherit', color: MUTED, padding: '3px 8px', background: 'none', border: 'none', borderLeft: `1px solid ${LINE}` }}>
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
const SIZE_TABLE = { WEB_SERVER: SIZES, DATABASE: DB_SIZES, WORKER: SIZES }; // 可選規格的元件
// 快取保存時間（與 internal/domain/sim/content.go 的 ttls 同步）
const TTLS = { short: { name: '短', sec: 5, hit: 60 }, mid: { name: '中', sec: 20, hit: 80 }, long: { name: '長', sec: 60, hit: 95 } };
const BATCHES = { 1: '逐次領', 500: '整批領' }; // 發號器一次給幾個號碼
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
  CACHE: ['快取', '存放常被讀取的資料，命中的讀取直接回應，不必往後送。沒命中的要往後查，所以後面一定要接資料來源。點它可以選保存時間：越長命中率越高，但內容更新後會有更久的舊版；讓更新的請求也經過快取，就會順便清掉舊版，代價是命中率略降。'],
  CDN: ['CDN', '放在離讀者近的地方，直接回應大部分的圖片和影片，海外讀者也不用等。其他請求只是經過，沒有加速。放在使用者後面。'],
  OBJECT_STORAGE: ['物件儲存', '便宜地存放圖片和影片。從 CDN、負載平衡器或伺服器接過去，圖片和影片會自動往這裡走，其他請求不會進來。'],
  DATABASE: ['資料庫', '永久保存資料，寫入的請求要送到這裡才算完成。'],
  MESSAGE_QUEUE: ['佇列', '把慢工作先排隊，讓使用者不用等。從伺服器接到佇列，再接到 Worker。流量暴增時工作只會等久一點，不會丟失；沒做成功的會回到佇列重做。可以放兩條佇列，點管線標籤選各自放行哪種工作，急件就不會排在大量工作後面。'],
  API_GATEWAY: ['限流閘道', '放在使用者後面的第一站，認出短時間內狂送請求的機器人，擋掉九成。真正的使用者不受影響。'],
  ID_GENERATOR: ['發號器', '發出絕不重複的號碼。從伺服器接過去，短網址就不必再向資料庫檢查短碼有沒有重複；但它當機時就領不到號碼。點它可以改成整批領：伺服器先領 500 個放著用，撐得過短暫當機。'],
  EXTERNAL_API: ['外部服務', '別家公司的服務，例如寄信商、金流商，從 Worker 或伺服器接過去。它又慢又不受你控制：變慢時，有些工作明明做完了卻等不到回應，重做就會寄兩封信、扣兩次款。把 Worker 也接到快取或資料庫，它會先查有沒有做過，就不會重複。'],
  WORKER: ['Worker', '在背景把佇列裡的工作做完。佇列後面可以接很多組，越多組消化越快。工作做完若要保存，再從 Worker 接到快取、資料庫或物件儲存。伺服器也能直接接 Worker，但忙不過來時工作會丟失。'],
};
function Help({ components, cluster, onClose }) {
  const row = (title, text) => (
    <div key={title} style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: 12, padding: '8px 0', borderTop: `1px solid ${LINE}` }}>
      <b style={{ fontSize: 13 }}>{title}</b><span style={{ fontSize: 13, lineHeight: 1.7, color: INK }}>{text}</span>
    </div>
  );
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(251,246,238,0.85)', zIndex: 10 }}>
      <div style={{ width: 'min(620px, 92%)', maxHeight: '90%', overflowY: 'auto', padding: '22px 26px', borderRadius: 24, background: CARD, boxShadow: SHADOW }}>
        <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>說明</div>
        {row('目標', '關卡時間內讓右側需求清單維持達成。需求亮紅燈超過寬限秒數就失敗。')}
        {row('評分', '三顆星各自獨立：過關、總花費不超過門檻、整場滿意度達標。滿意度是準時完成的請求占全部請求的比例，被丟棄或太慢都算不滿意。門檻寫在右側「評分」。')}
        {row('請求球', '每顆球是一個請求，顏色代表 HTTP 方法（GET 藍、POST 綠、PUT 橘、PATCH 青、DELETE 紅），圖片和影片是紫色。紅色虛線圈是被丟棄的請求。')}
        {row('使用者', '所有請求都從最左邊的使用者送出，再沿管線送進系統；沒接管線的請求會直接丟失。')}
        {row('元件', '從下方的元件列把元件拖進畫布放置，或點一下放到預設位置，除了資料庫只能放一組，其他都可以放很多台。點一下畫布上的元件可以換規格或移除（也可以按 Backspace）。')}
        {row('管線', '按住元件圖形拖到另一個元件放開即可建立。使用者、限流閘道、快取只有一個出口，伺服器、Worker 和 CDN 每種目的地各一條；負載平衡器和佇列能一對多，伺服器也能接多條佇列；超過時新管線會取代舊的。要移動元件請拖它下方的名稱。滑到管線上會出現標籤，決定這條管線放行哪些請求（全部／讀／寫）；拖曳中點可調整曲線；按 × 或雙擊管線刪除。')}
        {components.filter((c) => COMPONENT_HELP[c]).map((c) => row(...COMPONENT_HELP[c]))}
        {cluster && row('複本', '點資料庫或快取可以增加複本：每份都有一樣的資料，一起分擔讀取，主機掛掉約 5 秒後由複本接手。寫入每份都要做，所以不會變快；忙碌時複本會落後，讀到舊資料。新複本要先同步 8 秒。')}
        {cluster && row('分片', '把資料拆到多台，讀取和寫入都分散，一台掛掉也只影響那一片。但大家都看同一筆熱門資料時，壓力全在同一片，這時要靠複本或快取。更改分片數要停機搬資料。費用是單台 × 分片數 ×（1 + 複本數）。')}
        {components.includes('MESSAGE_QUEUE') && row('背景工作', '有些請求會帶出額外的工作，例如寄信、轉檔、推送給粉絲，用棕色的球表示。伺服器沒接佇列或 Worker 時要自己當場做完，使用者得一直等；動態牆例外，沒接時不會先推送，改成讀取時才現組，資料庫負擔較重。')}
        {components.includes('ID_GENERATOR') && row('內部查詢', '有些請求要先問到答案才能繼續，用灰色的球表示：領短碼、扣庫存、查有沒有做過。問不到，請求就失敗。搶購時，伺服器接到快取的管線放行寫入，庫存就會先在快取扣，資料庫輕鬆很多；但快取清空時庫存也會不見，要靠複本接手。')}
        {row('機器規格', '伺服器、資料庫和 Worker 各自選 S／M／L／XL，決定每秒可處理的請求數與每秒成本。遊戲開始後換規格，那台機器要停機重啟；新增的也要 8 秒開機。')}
        {row('突發事件', '流量暴增、伺服器當機、資料庫變慢、快取清空、CDN 失效、資料庫主機、Worker 或發號器當機、外部服務變慢。受影響的元件下方會顯示紅色標籤與剩餘秒數，時間到自動恢復。有些事件沒有預告，平常就要留備援。')}
        {row('重寫程式碼', '左側每類請求旁的「↑中 $4」按鈕：花錢提升某類請求的處理效率；新版本要點機器下方的版本標籤部署才會生效，部署期間該台機器不接流量。')}
        {row('數據', '完成／丟棄／延遲是每類請求的狀況；滿意度影響之後的人潮成長；成本是每秒花費，已花是累計。')}
        {row('預告', '重大事件發生前，左側會出現預告並倒數；事件帶來的流量會在幾十秒內慢慢爬升。遊戲不會自己暫停。')}
        {row('存檔', '一章是一場連續的遊戲，架構會一路延續。每段情境開頭自動存檔；失敗時可以帶著當時的架構回到存檔點重來，或整章重來。')}
        {row('時間', '按「開始」後開始計時，可隨時暫停（空白鍵）、切換倍速或重來；暫停時點請求球可看它的詳細資訊。開始前調整都不用停機。')}
        <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
          <button className="g-btn primary" onClick={onClose}>開始</button>
        </div>
      </div>
    </div>
  );
}

// 元件由玩家從托盤放置（同類可以很多台），管線由玩家自己拉；被移除的元件連帶移除它的管線
function buildDesign(parts, conns) {
  const comps = [{ id: 'u', type: 'TRAFFIC_SOURCE' }, ...parts.map((pt) => ({ id: pt.id, type: pt.type, properties: { ...(pt.size && { size: pt.size }), ...(pt.ttl && { ttl: pt.ttl }), ...(pt.batch && { batch: pt.batch }), ...(pt.shards && { shards: pt.shards, replicas: pt.replicas }) } }))];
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
      return [...ps, { id, type: pt.type, n: Math.max(0, ...same.map((x) => x.n)) + 1, size: SIZE_TABLE[pt.type] ? 'S' : undefined, ttl: pt.type === 'CACHE' ? 'mid' : undefined, batch: pt.type === 'ID_GENERATOR' ? 1 : undefined,
        ...(levelInfo?.cluster && ['DATABASE', 'CACHE'].includes(pt.type) && { shards: 1, replicas: 0 }) }];
    });
  };
  const removePart = (id) => {
    setParts((ps) => ps.filter((x) => x.id !== id));
    setConns((cs) => cs.filter((c) => c.from_id !== id && c.to_id !== id));
  };
  const setProp = (id, prop) => setParts((ps) => ps.map((x) => (x.id === id ? { ...x, ...prop } : x)));
  const onConnect = ({ source, target }) => {
    if (source === target || target === 'u' || conns.some((c) => c.from_id === source && c.to_id === target)) return; // 入口只出不進
    const typeOf = (id) => (id === 'u' ? 'TRAFFIC_SOURCE' : parts.find((x) => x.id === id)?.type);
    const src = typeOf(source), dst = typeOf(target);
    if (['DATABASE', 'OBJECT_STORAGE', 'ID_GENERATOR', 'EXTERNAL_API'].includes(src)) { setErr(`${TYPE_LABEL[src]}是終點，不能再往外接`); return; }
    if (src === 'MESSAGE_QUEUE' && dst !== 'WORKER') { setErr('佇列後面要接 Worker'); return; }
    if (dst === 'MESSAGE_QUEUE' && src !== 'WEB_SERVER') { setErr('佇列要從伺服器接過來'); return; }
    if (dst === 'WORKER' && !['WEB_SERVER', 'MESSAGE_QUEUE'].includes(src)) { setErr('Worker 要從佇列或伺服器接過來'); return; }
    if (dst === 'ID_GENERATOR' && src !== 'WEB_SERVER') { setErr('發號器要從伺服器接過來'); return; }
    if (dst === 'EXTERNAL_API' && !['WEB_SERVER', 'WORKER'].includes(src)) { setErr('外部服務要從 Worker 或伺服器接過來'); return; }
    // 出口限制：負載平衡器和背景工作能一對多；伺服器、Worker、CDN 每種目的地各一條（例如同時接快取和資料庫）；其他只有一個出口。超過就由新管線取代舊的
    const replaced = (c) => c.from_id === source && src !== 'LOAD_BALANCER' && !BACKGROUND.includes(dst) && (!['WEB_SERVER', 'WORKER', 'CDN'].includes(src) || typeOf(c.to_id) === dst);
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
  // 這一題所有的背景工作；接到佇列或 Worker 的管線可以只放行其中一種
  const jobs = useMemo(() => [...new Map((levelInfo?.events ?? []).flatMap((e) => e.traffic ?? []).filter((x) => x.profile.job).map((x) => [x.profile.job.path, x.profile.job])).values()], [levelInfo]);
  const edges = useMemo(() => {
    const nextJob = (path) => ['', ...jobs.map((j) => j.path)][(jobs.findIndex((j) => j.path === path) + 2) % (jobs.length + 1)];
    return design.connections.map((c) => ({ c, toJobs: BACKGROUND.includes(design.components.find((x) => x.id === c.to_id)?.type) })).map(({ c, toJobs }) => ({
    id: `${c.from_id}-${c.to_id}`, source: c.from_id, target: c.to_id, type: 'pipe',
    data: {
      traffic: c.traffic_type ?? '', bend: c.bend, jobs: toJobs ? jobs : undefined,
      onCycle: () => updateConn(c, (x) => ({ ...x, traffic_type: toJobs ? nextJob(x.traffic_type) : NEXT_TRAFFIC[x.traffic_type ?? ''] })),
      onBend: (bend) => updateConn(c, (x) => ({ ...x, bend })),
      onRemove: () => removeConn(`${c.from_id}-${c.to_id}`),
    },
  }));
  }, [design, jobs]);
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
    const open = levelInfo?.components ?? ['TRAFFIC_SOURCE'];
    setNodes((prev) => design.components.map((c) => {
      const old = prev.find((n) => n.id === c.id);
      if (old) return old;
      const n = parts.find((pt) => pt.id === c.id)?.n ?? 1;
      return { id: c.id, type: 'glyph', dragHandle: '.node-drag', deletable: c.id !== 'u', data: {},
        position: dropAt.current[c.id] ?? { x: columnOf(c.type, open) * 235, y: rowOf(c.type, n) } };
    }));
  }, [design, parts, setNodes, levelInfo]);

  // 組件增減時重新取景，避免新組件跑出畫面
  useEffect(() => {
    const id = setTimeout(() => fitView({ ...FIT, duration: 300 }), 50);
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
          shards: pt?.shards, replicas: pt?.replicas, onCluster: (prop) => setProp(n.id, prop),
          ttl: pt?.ttl, onSize: (size) => setProp(n.id, { size }), onTtl: (ttl) => setProp(n.id, { ttl }), batch: pt?.batch, onBatch: (batch) => setProp(n.id, { batch }), onRemove: () => removePart(n.id),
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

    // 節點在流程圖座標中的位置：中心、左右半寬、半高；物理在這個座標系算，畫面縮放平移不影響
    const world = (id) => anchorOf(getInternalNode(id));
    // 兩節點間的管線（不分方向）與它的曲線
    const pipeOf = (x, y) => {
      const c = designRef.current.connections.find((e) => (e.from_id === x && e.to_id === y) || (e.from_id === y && e.to_id === x));
      const a = c && world(c.from_id), b = c && world(c.to_id);
      return a && b ? { c, pts: pipeGeom(a, b, c.bend).pts, a, b } : null;
    };
    // 請求從管線進到節點的門口：管線末端，以及往外的方向（排隊的球堆在這裡）
    const doorOf = (from, to) => {
      const g = pipeOf(from, to);
      if (!g) return undefined;
      const end = g.pts[3], len = Math.hypot(end.x - g.b.x, end.y - g.b.y) || 1;
      return { x: end.x, y: end.y, nx: (end.x - g.b.x) / len, ny: (end.y - g.b.y) / len };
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
      if (d.job && !outs.length) { // 背景工作沒有人在等回應，做完就消失；佇列後面沒人處理就繼續等
        if (res.nodes.find((n) => n.id === node)?.type === 'MESSAGE_QUEUE') Object.assign(d, { state: 'queue', t: 0, wait: 1 });
        else d.state = 'done';
        return;
      }
      const pass = inP * (1 - dropProb(node));
      const pForward = outSum === 0 ? 0 : d.job ? 1 : pass > 0 ? Math.min(1, outSum / pass) : 1;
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

    // 物理：只有「排隊中、被丟棄」的球有實體；管線裡的球照引擎時間移動，不參與碰撞
    // 排隊的球被拉向門口擠成一團，不能穿進元件
    const physics = (dt) => {
      const W = {};
      const at = (id) => (W[id] ??= world(id));
      const solid = [];
      for (const d of dots) {
        const node = d.at;
        if (d.state !== 'queue' && d.state !== 'dead') { d.x = undefined; continue; }
        const w = at(node);
        if (!w) continue;
        if (d.x === undefined) Object.assign(d, { x: d.door?.x ?? w.x, y: (d.door?.y ?? w.y) + (d.jitter - 0.5) * 10, vx: 0, vy: 0 }); // 從管線進門：出現在管線末端，上下錯開才會擠成一團而不是一直線
        if (d.state === 'dead' && !d.kicked) Object.assign(d, { kicked: true, vx: (d.jitter - 0.5) * 360, vy: -220 - d.jitter * 120 });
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
          else { const dr = d.door ?? { x: w.x - w.rx, y: w.y, nx: -1, ny: 0 }; ax = (dr.x + dr.nx * 12 - d.x) * 40 - d.vx * 10; ay = (dr.y + dr.ny * 12 - d.y) * 40 - d.vy * 10; }
          d.vx += ax * h; d.vy += ay * h;
          d.x += d.vx * h; d.y += d.vy * h;
          if (d.state === 'dead') continue;
          // 元件外緣是實體：球不能擠進元件裡
          const ex = (d.x - w.x) / (w.rx + BALL_R), ey = (d.y - w.y) / (w.ry + BALL_R), e2 = ex * ex + ey * ey;
          if (e2 < 1 && e2 > 0) { const k = 1 / Math.sqrt(e2); d.x = w.x + (d.x - w.x) * k; d.y = w.y + (d.y - w.y) * k; d.vx *= 0.5; d.vy *= 0.5; }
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
        const waiting = {}; // 每條佇列門口畫出來的球數
        for (const d of dots) if (d.job && d.state === 'queue') waiting[d.at] = (waiting[d.at] ?? 0) + 1;
        res.scale = Math.max(1, Math.ceil((totalRps * 3) / MAX_DOTS));
        for (const e of res.edges) { // 背景工作從伺服器冒出來、內部查詢從發問的元件冒出來，不是使用者送的
          const p = res.profile_def.find((x) => x.id === e.profile);
          const from = res.nodes.find((n) => n.id === e.from)?.type;
          if (!(p.async && from === 'WEB_SERVER') && !(p.query && ['WEB_SERVER', 'WORKER'].includes(from))) continue;
          const key = `${e.from}|${e.to}|${p.id}`;
          spawnAcc[key] = (spawnAcc[key] ?? 0) + (e.rps * dt) / res.scale;
          while (spawnAcc[key] >= 1) {
            spawnAcc[key] -= 1;
            if ((waiting[e.to] ?? 0) < MAX_WAITING) dots.push({ profile: p.id, job: p.async, born: res.t, color: colorOf(p), path: [e.from], returning: false, jitter: Math.random(), state: 'hop', from: e.from, to: e.to, t: -Math.random() * MIN_INSIDE_SEC });
          }
        }
        for (const p of res.profile_def ?? []) {
          if (p.async || p.query) continue;
          spawnAcc[p.id] = (spawnAcc[p.id] ?? 0) + (res.profiles[p.id].offered_rps * dt) / res.scale;
          while (spawnAcc[p.id] >= 1) {
            spawnAcc[p.id] -= 1;
            dots.push({ profile: p.id, born: res.t, color: colorOf(p), path: ['u'], returning: false, jitter: Math.random(), state: 'inside', at: 'u', t: 0, dur: Math.random() * MIN_INSIDE_SEC }); // 錯開送出，不會一整排
          }
        }
        // 2. 推進每顆點
        for (const d of dots) {
          d.t += dt;
          if (d.state === 'queue' && d.t >= d.wait) Object.assign(d, { state: 'inside', t: 0 });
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
        if (d.state === 'queue' || d.state === 'dead') { // 物理球：流程圖座標轉畫面座標
          if (d.x === undefined) continue;
          x = d.x * zoom + vp.x;
          y = d.y * zoom + vp.y;
          if (d.state === 'dead') { alpha = Math.max(0, 1 - d.t / 0.9); color = LOST; } // 被丟棄：變成紅色虛線圈彈飛、淡出
        } else if (d.state === 'hop') { // 沿管線曲線走；回應走同一條管線的反方向
          const key = d.from < d.to ? `${d.from}|${d.to}` : `${d.to}|${d.from}`;
          const g = key in pipes ? pipes[key] : (pipes[key] = pipeOf(d.from, d.to));
          if (!g) continue;
          if (d.t < 0) continue; // 還沒出發
          const k = Math.min(1, d.t / (d.returning ? RETURN_HOP_SEC : HOP_SEC));
          const pt = bezier(g.pts, g.c.from_id === d.from ? k : 1 - k);
          x = pt.x * zoom + vp.x;
          y = pt.y * zoom + vp.y + (d.jitter - 0.5) * 8 * zoom;
        } else if (d.state === 'inside') {
          continue; // 在機器裡處理中：看不到，負載由狀態燈與負載條表示
        } else continue;
        d.sx = x; d.sy = y;
        const key = `${color}|${alpha.toFixed(1)}`;
        (batches[key] ??= []).push(x, y);
      }
      // 發亮的球：彩色外圈＋白色核心；被丟棄的是紅色虛線圈
      const disc = (pts, r) => {
        ctx.beginPath();
        for (let i = 0; i < pts.length; i += 2) { ctx.moveTo(pts[i] + r, pts[i + 1]); ctx.arc(pts[i], pts[i + 1], r, 0, Math.PI * 2); }
      };
      for (const [key, pts] of Object.entries(batches)) {
        const [color, alpha] = key.split('|');
        ctx.globalAlpha = +alpha;
        if (color === LOST) {
          ctx.strokeStyle = LOST; ctx.lineWidth = 1.5 * zoom; ctx.setLineDash([3 * zoom, 2 * zoom]);
          disc(pts, rad); ctx.stroke(); ctx.setLineDash([]);
          continue;
        }
        ctx.fillStyle = color; disc(pts, rad); ctx.fill();
        ctx.fillStyle = '#fff'; disc(pts, rad * 0.5); ctx.fill();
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
  const caption = { fontSize: 12, color: MUTED };
  const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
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
    addPart(pt, { x: f.x - NODE_W / 2, y: f.y - CY }); // 游標對準圖形中央
  };
  const campaign = levels.filter((l) => l.mode === 'campaign'), at = campaign.findIndex((l) => l.id === LEVEL_ID);
  const next = at >= 0 ? campaign[at + 1] : undefined; // 經典題沒有下一關
  const back = at >= 0 ? '?map' : './'; // 關卡回選關地圖，經典題回首頁
  const leaveGame = (e) => { if (!over && (ui?.t ?? 0) > 0 && !window.confirm('離開後這一場的進度不會保留，要離開嗎？')) e.preventDefault(); };
  const okCount = (ui?.rules ?? []).filter((r) => r.ok).length;

  const pct = ui ? Math.round(ui.satisfaction * 100) : 100;
  const totalRps = (ui?.profile_def ?? []).reduce((a, p) => a + (p.async || p.query ? 0 : ui.profiles[p.id].offered_rps), 0);
  const satColor = pct > 95 ? OK : pct > 70 ? WARN : ACCENT;

  return (
    <div style={{ position: 'relative', height: '100vh', width: '100vw', overflow: 'clip', background: BG, color: INK, fontFamily: FONT, fontSize: 14 }}>
      <Garden />
      <div ref={wrapRef} onPointerDownCapture={pickDot} onDragOver={(e) => { if (e.dataTransfer.types.includes('application/sdg-part')) e.preventDefault(); }} onDrop={dropPart}
        style={{ position: 'absolute', inset: 0 }}>
        <ReactFlow nodes={liveNodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={handleNodesChange}
          onConnect={onConnect} connectOnClick={false} connectionRadius={100} connectionMode="loose" onEdgeDoubleClick={(_, e) => removeConn(e.id)} connectionLineStyle={{ stroke: HI, strokeWidth: 4, strokeDasharray: '2 9', strokeLinecap: 'round' }} minZoom={0.35} fitView fitViewOptions={FIT} proOptions={{ hideAttribution: true }}>
          <Background color="#e3d8c8" gap={28} size={2} />
        </ReactFlow>
        <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
        {picked && paused && <DotInfo d={picked} t={ui?.t ?? 0} profile={ui?.profile_def?.find((p) => p.id === picked.profile)}
          name={(id) => liveNodes.find((n) => n.id === id)?.data.label ?? id} onClose={() => pick(null)} />}
      </div>

      <div className="topbar">
        <div className="pill">
          <a className="g-btn" href={back} onClick={leaveGame}>← {at >= 0 ? '選關' : '首頁'}</a>
          <span>
            <b style={{ fontSize: 15 }}>{levelInfo?.title ?? '載入中…'}</b>
            <span style={{ ...caption, display: 'block' }}>{cps.length > 0 && `${cps[stageIdx].title} · `}{clock(ui?.t ?? 0)} / {clock(levelInfo?.duration_sec ?? 0)}</span>
          </span>
          {cps.length > 0 ? (
            <span className="steps" role="img" aria-label={`第 ${stageIdx + 1} 段，共 ${cps.length} 段`}>
              {cps.map((c, i) => { const st = i < stageIdx || ui?.status === 'won' ? 'done' : i === stageIdx ? 'now' : ''; return <Fragment key={c.title}>{i > 0 && <i className={i <= stageIdx ? 'done' : ''} />}<span className={st} title={`${clock(c.at_sec)} ${c.title}`}>{st === 'done' && '✓'}</span></Fragment>; })}
            </span>
          ) : <Meter value={(ui?.t ?? 0) / (levelInfo?.duration_sec || 1)} color={STAR} />}
          <Metric icon={<><circle cx="10" cy="10" r="9" fill="#f2b63c" /><circle cx="10" cy="10" r="5.5" fill="#fbd98a" /></>} label={`$${ui?.spent?.toFixed(1) ?? '0.0'}`} sub={`每秒 $${ui?.cost_per_sec?.toFixed(2) ?? '0.00'}`} />
          <Metric icon={<path d="M10,17 C-4,8 4,0 10,6 C16,0 24,8 10,17 Z" fill="#ee7a75" />} label={`滿意度 ${pct}%`} sub={<Meter value={pct / 100} color={satColor} />} />
          <Metric icon={<path d="M1,11 H5 L8,4 L12,16 L15,11 H19" fill="none" stroke={OK} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />} label={`每秒 ${totalRps.toFixed(0)} 個請求`} sub={ui?.meteor ? <b style={{ color: ACCENT }}>流量暴增中</b> : `人潮 ${(ui?.growth_rps ?? 0) >= 0 ? '+' : ''}${(ui?.growth_rps ?? 0).toFixed(2)}/s`} />
        </div>
        <div className="pill controls">
          <button className={`g-btn ${paused ? 'primary' : ''}`} disabled={over} onClick={() => { setPaused((p) => !p); setBanner(null); }}>{paused ? ((ui?.t ?? 0) > 0 ? '▶ 繼續' : '▶ 開始') : '❚❚ 暫停'}</button>
          {[1, 2, 4].map((v) => <button key={v} className={`g-btn ${speed === v ? 'on' : ''}`} aria-pressed={speed === v} onClick={() => setSpeed(v)}>{v}×</button>)}
          <button className="g-btn" onClick={restart} title="從頭開始">↺ 重來</button>
          <button className="g-btn" onClick={() => setHelp(true)}>說明</button>
        </div>
      </div>

      <div className="side left" style={{ bottom: 150 }}>
        {ui?.profile_def?.length > 0 && (
          <div className="panel scroll">
            <b style={{ fontSize: 15 }}>請求</b>
            {ui.profile_def.map((p) => { // 花錢請工程師升級某類請求的程式碼；買了要部署到伺服器才生效
              const s = ui.profiles[p.id], cur = tierOf(ui.code, p.id), up = NEXT_TIER[cur];
              return (
                <div key={p.id} style={{ marginTop: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}><span style={{ width: 10, height: 10, borderRadius: 5, background: colorOf(p) }} />{p.name}
                    {!p.async && !p.query && !p.bot && <button className="g-btn" style={{ marginLeft: 'auto', padding: '2px 9px', fontSize: 12 }} disabled={!up || over}
                      aria-label={`重寫「${p.name}」的程式碼`} title={up ? `重寫程式碼：請${TIERS[up].name}處理「${p.name}」，速度更快，買完要部署` : '已是最好的程式碼'}
                      onClick={() => setErr(window.goSimBuyCode(p.id, up) ?? '')}>
                      {up ? `↑${TIERS[up].short} $${TIERS[up].price - TIERS[cur].price}` : `${TIERS[cur].short} ✓`}
                    </button>}
                  </div>
                  <div style={{ ...caption, fontFamily: MONO, fontSize: 11 }}>{p.query ? '內部查詢' : p.async ? '背景工作' : `${p.method} ${p.path}`}{p.job && ` · 每個帶出 ${p.fan} 份`}</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', margin: '3px 0 0', fontSize: 13 }}>
                    {[['完成', `${s.done_rps.toFixed(0)}/s`], s.dup_rps > 0.01 ? ['重複', `${s.dup_rps.toFixed(1)}/s`, ACCENT] : [p.bot ? '擋下' : '丟棄', `${s.drop_rps.toFixed(1)}/s`, !p.bot && s.drop_rps > 0.01 && ACCENT], p.async ? ['等待', s.wait_ms >= 999000 ? '沒人做' : `${((s.wait_ms ?? 0) / 1000).toFixed(1)}s`, s.wait_ms >= 999000 && ACCENT] : ['延遲', `${s.avg_latency_ms.toFixed(0)}ms`]].map(([k, v, c]) => <span key={k}><span style={{ ...caption, display: 'block', fontSize: 11 }}>{k}</span><span style={{ color: c || INK }}>{v}</span></span>)}
                  </div>
                </div>
              );
            })}
            <div style={{ ...caption, fontSize: 11, marginTop: 10 }}>1 顆球 = {ui.scale ?? 1} 個請求</div>
          </div>
        )}
        {!over && (ui?.upcoming ?? []).map((u) => ( // 預告：事件前倒數，讓玩家有時間準備
          <div key={u.forecast} className="panel" style={{ background: '#fff3d3' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><b>預告</b><span>{Math.ceil(u.in_sec)} 秒後</span></div>
            <div style={{ fontSize: 13, lineHeight: 1.6, marginTop: 3 }}>{u.forecast}</div>
          </div>
        ))}
      </div>

      <div className="side right">
        <div className="panel scroll">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <b style={{ fontSize: 15 }}>需求</b>
            <span style={caption}>{okCount} / {ui?.rules?.length ?? 0} 達成</span>
          </div>
          {[...(ui?.rules ?? [])].sort((a, b) => a.ok - b.ok).map((r) => ( // 紅燈排最前面，不會被捲到看不見
            <div key={r.id} style={{ margin: '6px 0', padding: '6px 11px', borderRadius: 12, background: r.ok ? PANEL : '#fde9e6' }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                <span style={{ width: 7, height: 7, borderRadius: 4, flexShrink: 0, background: r.ok ? OK : ACCENT }} />{r.text}
              </div>
              <div style={{ color: MUTED, fontSize: 11, marginTop: 1, paddingLeft: 15 }}>{r.detail}</div>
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
        <div className="panel" style={{ flexShrink: 0 }}>
          {levelInfo && (() => { // 三顆星各自獨立：過關、省錢、整場滿意度
            const spent = ui?.spent ?? 0, sat = ui?.overall_sat ?? 1;
            const stars = [
              ['過關', ui?.status === 'failed' ? '失敗' : ui?.status === 'won' ? '達成' : '進行中', ui?.status !== 'failed', ui?.status === 'failed'],
              [`總花費 ≤ $${levelInfo.star_cost}`, `$${spent.toFixed(1)}`, spent <= levelInfo.star_cost, spent > levelInfo.star_cost], // 花掉就回不來，劃掉
              [`整場滿意度 ≥ ${Math.round(levelInfo.star_sat * 100)}%`, `${(sat * 100).toFixed(1)}%`, sat >= levelInfo.star_sat, false],
            ];
            return (
              <div>
                <b style={{ fontSize: 15 }}>評分</b>
                {stars.map(([text, now, ok, lost]) => (
                  <div key={text} style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8, fontSize: 13, color: ok ? INK : MUTED }}>
                    <span style={{ fontSize: 15, color: ok ? STAR : LINE }}>★</span>
                    <span style={{ flex: 1, textDecoration: lost ? 'line-through' : 'none' }}>{text}</span>
                    <span style={{ fontSize: 12, color: ok ? MUTED : ACCENT }}>{now}</span>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      </div>

      {levelInfo && <Tray parts={PARTS.filter((pt) => has(pt.type))} placed={parts} onAdd={(pt) => addPart(pt)} />}

      {/* 中央訊息：不擋住底下的元件，只有 × 可點 */}
      <div style={{ position: 'absolute', top: 82, left: '50%', transform: 'translateX(-50%)', width: 'min(480px, 90%)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, pointerEvents: 'none', zIndex: 5 }}>
        {err && <div role="alert" className="panel" style={{ padding: '8px 16px', background: '#fde9e6', color: '#a93431' }}>⚠ {err}</div>}
        {toast && <div style={{ padding: '6px 14px', borderRadius: 16, background: HI, color: '#fff', fontSize: 12, fontWeight: 600 }}>✓ {toast}</div>}
        {banner && !over && (
          <div className="panel" style={{ position: 'relative', width: '100%', boxSizing: 'border-box', borderLeft: `5px solid ${banner.meteor ? ACCENT : OK}` }}>
            <div style={caption}>{banner.meteor ? '突發事件' : '事件'}</div>
            <div style={{ fontSize: 15, lineHeight: 1.7, paddingRight: 16 }}>{banner.message}</div>
            {banner.rules.map((r) => <div key={r} style={{ marginTop: 4, fontSize: 13 }}><b style={{ color: HI }}>新需求</b>{' '}{r}</div>)}
            <button aria-label="關閉" style={{ pointerEvents: 'auto', position: 'absolute', top: 8, right: 10, border: 'none', background: 'none', color: MUTED, cursor: 'pointer', fontSize: 18 }} onClick={() => setBanner(null)}>×</button>
          </div>
        )}
      </div>

      {help && <Help components={levelInfo?.components ?? []} cluster={levelInfo?.cluster} onClose={closeHelp} />}
      {over && (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(251,246,238,0.8)', zIndex: 5 }}>
          <div className="panel" style={{ padding: '26px 34px', textAlign: 'center', minWidth: 300, maxWidth: 440 }}>
            <div style={caption}>結果</div>
            <div style={{ fontSize: 28, fontWeight: 700, margin: '4px 0', color: ui.status === 'won' ? HI : ACCENT }}>{ui.status === 'won' ? '過關' : '失敗'}</div>
            {ui.status === 'won' && <div role="img" aria-label={`${ui.stars} 顆星`} style={{ fontSize: 34, letterSpacing: 6, color: STAR }}>{'★'.repeat(ui.stars)}<span style={{ color: LINE }}>{'★'.repeat(3 - ui.stars)}</span></div>}
            <div style={{ margin: '10px 0 18px', color: MUTED, fontSize: 13 }}>{ui.status === 'won' ? `總花費 $${ui.spent.toFixed(1)}（≤ $${levelInfo.star_cost}）· 整場滿意度 ${(ui.overall_sat * 100).toFixed(1)}%（≥ ${Math.round(levelInfo.star_sat * 100)}%）` : ui.fail_reason}</div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
              {ui.status === 'failed' && saved.current && <button className="g-btn primary" onClick={restoreCheckpoint}>↩ 回到存檔點：{saved.current.title}</button>}
              <button className={`g-btn ${(ui.status === 'won' && next) || (ui.status === 'failed' && saved.current) ? '' : 'primary'}`} onClick={restart}>↺ {cps.length ? '整章重來' : '再玩一次'}</button>
              {ui.status === 'won' && next && <a href={`?level=${next.id}`} className="g-btn primary">下一關：{next.title} →</a>}
              {ui.status === 'won' && <a href={back} className="g-btn">{at >= 0 ? '選關' : '回首頁'}</a>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 上方資訊列的小圖示＋數值、進度條
const Meter = ({ value, color }) => <span style={{ display: 'block', width: 96, height: 6, marginTop: 4, borderRadius: 3, background: LINE, overflow: 'hidden' }}><span style={{ display: 'block', width: `${Math.min(1, value) * 100}%`, height: '100%', borderRadius: 3, background: color }} /></span>;
const Metric = ({ icon, label, sub }) => (
  <span style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 16, borderLeft: `1px solid ${LINE}` }}>
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">{icon}</svg>
    <span style={{ minWidth: 72 }}><b style={{ display: 'block', fontSize: 14, whiteSpace: 'nowrap' }}>{label}</b><span style={{ fontSize: 11, color: MUTED }}>{sub}</span></span>
  </span>
);

export default function DotsPrototype() {
  return <ReactFlowProvider><Inner /></ReactFlowProvider>;
}
