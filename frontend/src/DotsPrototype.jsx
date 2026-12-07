// v2 遊戲畫面（預設首頁，舊畫面用 ?legacy）：Go 引擎 (goSim*) 計算流量，每顆圓點 = 一次請求。規格見 DESIGN_V2.md。
import { useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Background, Handle, Position, useNodesState, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const LEVEL_ID = new URLSearchParams(location.search).get('level') ?? 'blog'; // 關卡規劃見 LEVELS.md
const MAX_DOTS = 20000; // 超過才合併成「1 點 = N 請求」
const HOP_SEC = 0.25; // 圓點在線上移動的模擬秒數（純視覺）
const RETURN_HOP_SEC = 0.15;
const MIN_INSIDE_SEC = 0.2; // 在節點內處理的最短顯示時間（純視覺，讓「進入節點」看得見）
const RETURN_INSIDE_SEC = 0.1;

// 紙感配色：暖白底、細線、單一強調色；組件是等角方塊
const BG = '#f6f3ee';
const PANEL = '#fbfaf7';
const LINE = '#e4ded4';
const INK = '#2b2a28';
const MUTED = '#8a847a';
const ACCENT = '#d4553a';
const OK = '#3f8f5f';
const WARN = '#c98a1b';
const FONT = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif';
const MONO = 'ui-monospace, "JetBrains Mono", "SFMono-Regular", Consolas, monospace';
const NODE_POS = {
  u: { x: 0, y: 130, label: '使用者', code: 'USR', dark: true },
  s: { x: 260, y: 130, label: '網頁伺服器', code: 'WEB' },
  c: { x: 540, y: 0, label: '快取', code: 'C' },
  db: { x: 800, y: 260, label: '資料庫', code: 'DB' },
};
const NODE_W = 140, NODE_CY = 52; // 節點寬與方塊中心高度（圓點與連線對齊這裡）
const SIZE_SCALE = { S: 0.75, M: 0.9, L: 1.05, XL: 1.25 }; // 機器越大方塊越大

// 程式碼等級（與 internal/domain/sim/code.go 的 tiers 同步）：花錢請越高級的工程師，處理請求越快
const TIERS = {
  low: { name: '實習生', short: '低', price: 0, color: '#f3e3df' },
  mid: { name: '一般工程師', short: '中', price: 4, color: '#f5ecd7' },
  high: { name: '資深工程師', short: '高', price: 10, color: '#e3efe6' },
};
const NEXT_TIER = { low: 'mid', mid: 'high' };

// 伺服器機器大小（與 internal/domain/sim/sim.go 的 sizes 同步）：越大越不划算，遊戲開始後換規格要停機
const SIZES = { S: { qps: 10, cost: 0.02 }, M: { qps: 40, cost: 0.05 }, L: { qps: 100, cost: 0.15 }, XL: { qps: 200, cost: 0.40 } };
const tierOf = (code, pid) => code?.[pid] ?? 'low';
const sameCode = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].every((k) => tierOf(a, k) === tierOf(b, k));
const loadOf = (s) => (s && s.max_queue ? Math.min(1, Math.max(s.backlog / s.max_queue, s.capacity ? s.in_rps / s.capacity : 0)) : 0);
const loadColor = (l) => (l > 0.85 ? ACCENT : l > 0.6 ? WARN : '#9bb8a5');

// 等角方塊；左面由下往上填滿 = 負載
function Cube({ k, load, dark, code, down }) {
  const cx = NODE_W / 2, cy = NODE_CY, w = 30 * k, h = 17 * k, H = 34 * k;
  const t = cy - H / 2, b = cy + H / 2;
  const pts = (...p) => p.map(([x, y]) => `${x},${y}`).join(' ');
  const fillTop = b - load * H;
  const stroke = { stroke: INK, strokeWidth: 1.2, strokeLinejoin: 'round', strokeDasharray: down ? '3 3' : undefined };
  return (
    <svg width={NODE_W} height={NODE_CY * 2 + 8} style={{ overflow: 'visible', opacity: down ? 0.55 : 1 }}>
      <ellipse cx={cx} cy={b + h + 6} rx={w * 1.2} ry={h * 0.5} fill={INK} opacity="0.06" />
      <polygon points={pts([cx - w, t], [cx, t + h], [cx, b + h], [cx - w, b])} fill={dark ? '#3d3b38' : '#f1ede6'} {...stroke} />
      {load > 0 && <polygon points={pts([cx - w, fillTop], [cx, fillTop + h], [cx, b + h], [cx - w, b])} fill={loadColor(load)} opacity="0.85" />}
      <polygon points={pts([cx, t + h], [cx + w, t], [cx + w, b], [cx, b + h])} fill={dark ? '#2b2a28' : '#e2dcd2'} {...stroke} />
      <polygon points={pts([cx, t - h], [cx + w, t], [cx, t + h], [cx - w, t])} fill={dark ? '#5b5853' : '#fbfaf7'} {...stroke} />
      <text x={cx} y={t + 4} textAnchor="middle" fontFamily={MONO} fontSize={11 * Math.min(1, k + 0.1)} fontWeight="600" fill={dark ? '#fbfaf7' : INK}>{code}</text>
    </svg>
  );
}

function CubeNode({ id, data }) {
  const p = NODE_POS[id];
  const s = data.stat;
  const load = id === 'u' ? 0 : loadOf(s);
  const k = SIZE_SCALE[data.size] ?? 0.95;
  const down = data.instances?.length > 0 && data.instances.every((m) => m.deploy_left > 0);
  const handle = { opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, top: NODE_CY };
  return (
    <div style={{ width: NODE_W, textAlign: 'center', fontFamily: FONT, color: INK }}>
      <Cube k={k} load={load} dark={p.dark} code={p.code} down={down} />
      <div style={{ fontSize: 12, marginTop: -2 }}>
        {p.label}{data.size && <span style={{ color: MUTED }}> · {data.size}</span>}{data.count > 1 && <span style={{ color: MUTED }}> ×{data.count}</span>}
      </div>
      <div style={{ fontFamily: MONO, fontSize: 11, color: MUTED, marginTop: 2 }}>
        {down ? '重啟中…' : id === 'u' ? `${(s?.in_rps ?? 0).toFixed(1)} req/s`
          : s ? <>{Math.round(load * 100)}% · {s.latency_ms.toFixed(0)}ms{s.drop_rps > 0.01 && <span style={{ color: ACCENT }}> · 丟 {s.drop_rps.toFixed(1)}/s</span>}</> : '—'}
      </div>
      {data.instances?.length > 0 && <Machines data={data} />}
      <Handle type="target" position={Position.Left} style={{ ...handle, left: NODE_W / 2 - 30 * k }} />
      <Handle type="source" position={Position.Right} style={{ ...handle, right: NODE_W / 2 - 30 * k }} />
    </div>
  );
}
const nodeTypes = { cube: CubeNode };

// 伺服器裡的每台機器：顯示跑的版本；點一台＝只部署這台（滾動部署），「全部部署」＝一起換（會停機）
function Machines({ data }) {
  const stale = data.instances.map((m, i) => (m.deploy_left > 0 || sameCode(m.code, data.latest) ? -1 : i)).filter((i) => i >= 0);
  const chip = { minWidth: 22, padding: '1px 5px', borderRadius: 4, border: `1px solid ${LINE}`, fontSize: 11, color: INK, fontFamily: MONO, cursor: 'pointer' };
  return (
    <div className="nodrag" style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 3, justifyContent: 'center' }}>
      {data.instances.map((m, i) => {
        const deploying = m.deploy_left > 0;
        const outdated = !deploying && stale.includes(i);
        const tiers = data.profiles.map((p) => TIERS[tierOf(m.code, p.id)].short).join('');
        return (
          <button key={i} style={{ ...chip, background: deploying ? '#eef2f7' : outdated ? '#fff' : '#eef5ef', borderStyle: outdated ? 'dashed' : 'solid', borderColor: outdated ? MUTED : LINE }}
            title={deploying ? '重啟中，暫停接客' : outdated ? '舊版本，點一下部署最新程式碼' : '已是最新版本'}
            disabled={deploying || !outdated} onClick={() => data.onDeploy([i])}>
            {deploying ? `${Math.ceil(m.deploy_left)}s` : `${outdated ? '↑' : ''}${tiers}`}
          </button>
        );
      })}
      {stale.length > 0 && <button style={{ ...chip, background: INK, color: '#fff', borderColor: INK }} title="所有舊版本機器一起部署，期間不接客" onClick={() => data.onDeploy(stale)}>部署全部</button>}
    </div>
  );
}

// 玩家的架構選擇 → 引擎吃的 Design JSON
function buildDesign(a) {
  const comps = [
    { id: 'u', type: 'TRAFFIC_SOURCE' },
    { id: 's', type: 'WEB_SERVER', properties: { instances: a.servers, size: a.size } },
  ];
  const conns = [{ from_id: 'u', to_id: 's' }];
  if (a.cache) comps.push({ id: 'c', type: 'CACHE' });
  if (a.db) comps.push({ id: 'db', type: 'DATABASE', properties: { instances: a.dbs } });
  if (a.cache && a.db) conns.push({ from_id: 's', to_id: 'c', traffic_type: 'read' }, { from_id: 's', to_id: 'db', traffic_type: 'write' }, { from_id: 'c', to_id: 'db' });
  else if (a.cache) conns.push({ from_id: 's', to_id: 'c', traffic_type: 'read' });
  else if (a.db) conns.push({ from_id: 's', to_id: 'db' });
  return { id: 'proto', components: comps, connections: conns };
}

function Inner() {
  const [arch, setArch] = useState({ servers: 1, size: 'S', cache: false, db: false, dbs: 1 });
  const design = useMemo(() => buildDesign(arch), [arch]);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const edges = useMemo(() => design.connections.map((c) => ({
    id: `${c.from_id}-${c.to_id}`, source: c.from_id, target: c.to_id, type: 'straight',
    label: c.traffic_type && (c.traffic_type === 'read' ? '讀' : '寫'),
    style: { stroke: '#b9b1a4', strokeWidth: 1.2, strokeDasharray: '4 4' },
    labelStyle: { fill: MUTED, fontFamily: FONT, fontSize: 11 }, labelBgStyle: { fill: BG }, labelBgPadding: [4, 2],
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
  const [levelInfo, setLevelInfo] = useState(null);

  const ctl = useRef({ paused: true, speed: 1 });
  useEffect(() => { ctl.current = { paused, speed }; }, [paused, speed]);

  // 節點跟著架構增減，保留玩家拖過的位置
  useEffect(() => {
    setNodes((prev) => design.components.map((c) => prev.find((n) => n.id === c.id) ?? {
      id: c.id, type: 'cube', position: { x: NODE_POS[c.id].x, y: NODE_POS[c.id].y }, data: {},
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
          stat, count, size: n.id === 's' ? arch.size : null,
          instances: stat?.instances, latest: ui?.code, profiles: ui?.profile_def ?? [],
          onDeploy: (idx) => setErr(window.goSimDeploy(n.id, JSON.stringify(idx)) ?? ''),
        },
      };
    });
  }, [nodes, ui, arch]);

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

    const center = (id) => {
      const n = getInternalNode(id);
      if (!n) return null;
      const vp = getViewport(), p = n.internals.positionAbsolute;
      return { x: (p.x + NODE_W / 2) * vp.zoom + vp.x, y: (p.y + NODE_CY) * vp.zoom + vp.y, hw: 32 * vp.zoom }; // 對齊方塊中心與左右緣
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
            const d = { profile: p.id, color: p.color, path: ['u'], returning: false, jitter: Math.random(), at: 'u' };
            route(d); // 使用者端只知道入口（第一條線），之後每一站都由節點決定
            dots.push(d);
          }
        }
        // 2. 推進每顆點
        for (const d of dots) {
          d.t += dt;
          if (d.state === 'queue' && d.t >= d.wait) Object.assign(d, { state: 'inside', t: 0 });
          else if (d.state === 'inside' && d.t >= d.dur) d.returning ? passBack(d) : route(d);
          else if (d.state === 'hop' && d.t >= (d.returning ? RETURN_HOP_SEC : HOP_SEC)) {
            if (d.to === 'u') d.state = 'done'; // 回到使用者手上
            else arrive(d, d.to);
          }
        }
        dots = dots.filter((d) => d.state !== 'done' && !(d.state === 'dead' && d.t > 0.7));
      }

      // 3. 繪圖：每顆請求是一個小實心點，同顏色同透明度批次畫成一個 path，數萬顆也撐得住
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const zoom = getViewport().zoom, rad = 4 * zoom;
      const centers = { u: center('u') };
      for (const n of res.nodes) centers[n.id] = center(n.id);

      const waitIdx = {};
      const batches = {};
      for (const d of dots) {
        let x, y, alpha = d.returning ? 0.45 : 0.9, color = d.color;
        if (d.state === 'hop') {
          const a = centers[d.from], b = centers[d.to];
          if (!a || !b) continue;
          const k = Math.min(1, d.t / (d.returning ? RETURN_HOP_SEC : HOP_SEC));
          const ax = a.x + (d.returning ? -a.hw : a.hw), bx = b.x + (d.returning ? b.hw : -b.hw);
          x = ax + (bx - ax) * k;
          y = a.y + (b.y - a.y) * k + (d.jitter - 0.5) * 6 * zoom;
        } else if (d.state === 'inside') {
          continue; // 在方塊裡處理中：看不到，負載由方塊填色表示
        } else if (d.state === 'queue') {
          const p = centers[d.at];
          if (!p) continue;
          const i = (waitIdx[d.at] = (waitIdx[d.at] ?? 0) + 1); // 排隊：在入口前排成整齊的方陣
          x = p.x - p.hw - (6 + Math.floor((i - 1) / 6) * 6) * zoom;
          y = p.y + (((i - 1) % 6) - 2.5) * 6 * zoom;
        } else if (d.state === 'dead') {
          const p = centers[d.at];
          if (!p) continue;
          x = p.x - p.hw - 8 * zoom + (d.jitter - 0.5) * 16 * zoom;
          y = p.y + (d.t / 0.7) * 40 * zoom; // 被丟棄：往下掉並淡出
          alpha = Math.max(0, 1 - d.t / 0.7);
          color = ACCENT;
        } else continue;
        const key = `${color}|${alpha.toFixed(1)}`;
        (batches[key] ??= []).push(x, y);
      }
      for (const [key, pts] of Object.entries(batches)) {
        const [color, alpha] = key.split('|');
        ctx.globalAlpha = +alpha;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i += 2) { ctx.moveTo(pts[i] + rad, pts[i + 1]); ctx.arc(pts[i], pts[i + 1], rad, 0, Math.PI * 2); }
        ctx.fill();
        ctx.globalAlpha = +alpha * 0.55; // 左上高光，讓點看起來是圓球
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        for (let i = 0; i < pts.length; i += 2) { const hx = pts[i] - rad * 0.35, hy = pts[i + 1] - rad * 0.35; ctx.moveTo(hx + rad * 0.35, hy); ctx.arc(hx, hy, rad * 0.35, 0, Math.PI * 2); }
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
  const btn = { padding: '6px 12px', background: '#fff', color: INK, border: `1px solid ${LINE}`, borderRadius: 6, cursor: 'pointer', fontFamily: FONT, fontSize: 13 };
  const primary = { ...btn, background: ACCENT, borderColor: ACCENT, color: '#fff' };
  const seg = (on) => ({ ...btn, borderRadius: 0, marginLeft: -1, background: on ? INK : '#fff', color: on ? '#fff' : INK, borderColor: on ? INK : LINE });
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
  const has = (type) => levelInfo?.components.includes(type); // 只顯示本關開放的組件
  const stepper = (label, value, onDec, onInc) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
      <span style={caption}>{label}</span>
      <button style={{ ...btn, padding: '2px 8px' }} onClick={onDec}>−</button>
      <span style={{ fontFamily: MONO }}>{value}</span>
      <button style={{ ...btn, padding: '2px 8px' }} onClick={onInc}>+</button>
    </span>
  );
  const toggle = (label, on, onChange) => (
    <button style={{ ...btn, background: on ? INK : '#fff', color: on ? '#fff' : INK, borderColor: on ? INK : LINE }} onClick={() => onChange(!on)}>{on ? '✓' : '+'} {label}</button>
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
                <span style={{ width: 9, height: 9, borderRadius: 5, background: p.color }} />{p.name}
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
        {ui?.meteor && <span style={{ ...caption, color: '#fff', background: ACCENT, padding: '3px 8px', borderRadius: 4, letterSpacing: 0.5 }}>流量暴增中</span>}
        <span style={caption}>{ui?.dots ?? 0} 顆球 · 1 顆 = {ui?.scale ?? 1} 個請求</span>
      </div>
      {err && <div style={{ padding: '8px 20px', color: ACCENT, borderBottom: `1px solid ${LINE}` }}>⚠ {err}</div>}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <div ref={wrapRef} style={{ flex: 1, position: 'relative', margin: 14, border: `1px solid ${LINE}`, borderRadius: 10, background: '#fdfcfa', overflow: 'hidden' }}>
          <ReactFlow nodes={liveNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} fitView fitViewOptions={{ padding: 0.3, maxZoom: 1.8 }} proOptions={{ hideAttribution: true }}>
            <Background color="#e6e0d6" gap={24} size={1.2} />
          </ReactFlow>
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
          {banner && !over && (
            <div style={{ position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', width: 'min(520px, 90%)', padding: '14px 18px', borderRadius: 8, background: '#fff', border: `1px solid ${LINE}`, borderLeft: `3px solid ${ACCENT}`, boxShadow: '0 6px 24px rgba(43,42,40,0.08)' }}>
              <div style={{ ...caption, marginBottom: 6 }}>{banner.meteor ? '突發事件' : '事件'} · {(ui?.t ?? 0).toFixed(0)}s</div>
              <div style={{ fontSize: 15, lineHeight: 1.7 }}>{banner.message}</div>
              {banner.rules.map((r) => <div key={r} style={{ marginTop: 6, fontSize: 13 }}><span style={{ color: ACCENT }}>新需求</span>{' '}{r}</div>)}
              <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                {paused ? <span style={{ ...caption, letterSpacing: 0 }}>調整好架構後按「▶ 繼續」</span>
                  : <button style={btn} onClick={() => setBanner(null)}>知道了</button>}
              </div>
            </div>
          )}
          {over && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(246,243,238,0.82)' }}>
              <div style={{ padding: '24px 32px', borderRadius: 10, background: '#fff', border: `1px solid ${LINE}`, boxShadow: '0 10px 30px rgba(43,42,40,0.1)', textAlign: 'center', minWidth: 300, maxWidth: 420 }}>
                <div style={caption}>結果</div>
                <div style={{ fontSize: 26, fontWeight: 700, margin: '6px 0', color: ui.status === 'won' ? INK : ACCENT }}>{ui.status === 'won' ? '過關' : '失敗'}</div>
                {ui.status === 'won' && <div style={{ fontSize: 26, letterSpacing: 4, color: ACCENT }}>{'★'.repeat(ui.stars)}<span style={{ color: LINE }}>{'★'.repeat(3 - ui.stars)}</span></div>}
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
            <div key={r.id} style={{ margin: '10px 0', padding: '10px 12px', borderRadius: 8, border: `1px solid ${r.ok ? LINE : ACCENT}`, background: '#fff' }}>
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
