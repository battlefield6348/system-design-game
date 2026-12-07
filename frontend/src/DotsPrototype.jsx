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
const EYES_MAX_DOTS = 3000; // 點太多時省略眼睛，維持效能

// Q 版配色：奶油底、粗描邊、粉彩
const INK = '#5a4a42';
const FONT = '"Arial Rounded MT Bold", "jf-openhuninn", "Noto Sans TC", ui-rounded, sans-serif';
const NODE_POS = {
  u: { x: 0, y: 130, label: '使用者', icon: '🏠', bg: '#ffd6e7' },
  s: { x: 260, y: 130, label: '網頁伺服器', icon: '🖥️', bg: '#cdeafe' },
  c: { x: 540, y: 0, label: '快取', icon: '⚡', bg: '#fff1b8' },
  db: { x: 800, y: 260, label: '資料庫', icon: '🗄️', bg: '#d9f7be' },
};

// 程式碼等級（與 internal/domain/sim/code.go 的 tiers 同步）：花錢請越高級的工程師，處理請求越快
const TIERS = {
  low: { name: '實習生', short: '低', price: 0, color: '#ffccc7' },
  mid: { name: '一般工程師', short: '中', price: 4, color: '#fff1b8' },
  high: { name: '資深工程師', short: '高', price: 10, color: '#d9f7be' },
};
const NEXT_TIER = { low: 'mid', mid: 'high' };

// 伺服器機器大小（與 internal/domain/sim/sim.go 的 sizes 同步）：越大越不划算，遊戲開始後換規格要停機
const SIZES = { S: { qps: 10, cost: 0.02 }, M: { qps: 40, cost: 0.05 }, L: { qps: 100, cost: 0.15 }, XL: { qps: 200, cost: 0.40 } };
const tierOf = (code, pid) => code?.[pid] ?? 'low';
const sameCode = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].every((k) => tierOf(a, k) === tierOf(b, k));

// 依負載決定表情：沒流量睡覺、正常開心、吃緊冒汗、丟請求暈倒
function moodOf(stat, isSource, unhappyUsers) {
  if (isSource) return unhappyUsers ? 'dizzy' : 'happy';
  if (!stat || stat.in_rps === 0) return 'sleep';
  if (stat.drop_rps > 0.01) return 'dizzy';
  if (stat.backlog / stat.max_queue > 0.3 || stat.in_rps / stat.capacity > 0.85) return 'sweat';
  return 'happy';
}

function Face({ mood }) {
  const eye = (cx) => mood === 'dizzy'
    ? <path key={cx} d={`M${cx - 4} 11 l8 8 M${cx + 4} 11 l-8 8`} stroke={INK} strokeWidth="2.5" strokeLinecap="round" />
    : mood === 'sleep'
      ? <path key={cx} d={`M${cx - 5} 15 Q${cx} 20 ${cx + 5} 15`} stroke={INK} strokeWidth="2.5" fill="none" strokeLinecap="round" />
      : <g key={cx}><circle cx={cx} cy="15" r="4.5" fill={INK} /><circle cx={cx + 1.5} cy="13.5" r="1.5" fill="#fff" /></g>;
  const mouth = {
    happy: 'M24 25 Q30 32 36 25',
    sweat: 'M25 28 L35 28',
    dizzy: 'M22 29 Q26 25 30 29 Q34 33 38 29',
    sleep: 'M27 27 Q30 29 33 27',
  }[mood];
  return (
    <svg width="60" height="36" viewBox="0 0 60 36" style={{ overflow: 'visible' }}>
      {[18, 42].map(eye)}
      <circle cx="9" cy="23" r="4" fill="#ff9eb5" opacity="0.7" />
      <circle cx="51" cy="23" r="4" fill="#ff9eb5" opacity="0.7" />
      <path d={mouth} stroke={INK} strokeWidth="2.5" fill="none" strokeLinecap="round" />
      {mood === 'sweat' && <path d="M56 2 Q60 9 56 11 Q52 9 56 2" fill="#69c0ff" stroke={INK} strokeWidth="1" />}
      {mood === 'sleep' && <text x="52" y="4" fontSize="11" fill={INK} fontFamily={FONT}>z</text>}
    </svg>
  );
}

// 每個組件是一隻 Q 版小角色，頭頂圖示、肚子是負載條
function CuteNode({ id, data }) {
  const p = NODE_POS[id];
  const s = data.stat;
  const load = s && s.max_queue ? Math.min(1, Math.max(s.backlog / s.max_queue, s.capacity ? s.in_rps / s.capacity : 0)) : 0;
  const handle = { background: INK, width: 10, height: 10, border: '2px solid #fff' };
  return (
    <div style={{ width: 120, textAlign: 'center', fontFamily: FONT }}>
      <div style={{ position: 'relative', height: 100, borderRadius: '50% 50% 44% 44%', background: p.bg, border: `3px solid ${INK}`, boxShadow: `0 5px 0 ${INK}`, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
        <div style={{ position: 'absolute', top: -18, fontSize: 26 }}>{p.icon}</div>
        <Face mood={data.mood} />
        {id !== 'u' && (
          <div style={{ width: 60, height: 8, borderRadius: 8, background: '#fff', border: `2px solid ${INK}`, overflow: 'hidden' }}>
            <div style={{ width: `${load * 100}%`, height: '100%', background: load > 0.85 ? '#ff7875' : load > 0.6 ? '#ffc53d' : '#73d13d' }} />
          </div>
        )}
        {data.count > 1 && !data.instances?.length && <div style={{ position: 'absolute', right: -10, top: -6, background: '#fff', border: `2px solid ${INK}`, borderRadius: 12, padding: '0 6px', fontSize: 13, color: INK }}>×{data.count}</div>}
      </div>
      <div style={{ marginTop: 8, display: 'inline-block', padding: '2px 10px', borderRadius: 12, background: '#fff', border: `2px solid ${INK}`, color: INK, fontSize: 13 }}>{p.label}{data.size && ` ${data.size}`}</div>
      {data.instances?.length > 0 && <Machines data={data} />}
      <Handle type="target" position={Position.Left} style={{ ...handle, top: 52 }} />
      <Handle type="source" position={Position.Right} style={{ ...handle, top: 52 }} />
    </div>
  );
}
const nodeTypes = { cute: CuteNode };

// 伺服器裡的每台機器：顯示跑的版本；點一台＝只部署這台（滾動部署），「全部部署」＝一起換（會停機）
function Machines({ data }) {
  const stale = data.instances.map((m, i) => (m.deploy_left > 0 || sameCode(m.code, data.latest) ? -1 : i)).filter((i) => i >= 0);
  const chip = { minWidth: 22, padding: '1px 4px', borderRadius: 8, border: `2px solid ${INK}`, fontSize: 11, color: INK, fontFamily: FONT, cursor: 'pointer' };
  return (
    <div className="nodrag" style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 3, justifyContent: 'center', width: 160, marginLeft: -20 }}>
      {data.instances.map((m, i) => {
        const deploying = m.deploy_left > 0;
        const outdated = !deploying && stale.includes(i);
        const tiers = data.profiles.map((p) => TIERS[tierOf(m.code, p.id)].short).join('');
        return (
          <button key={i} style={{ ...chip, background: deploying ? '#d6e4ff' : outdated ? '#fff' : '#d9f7be', borderStyle: outdated ? 'dashed' : 'solid' }}
            title={deploying ? '部署中，暫停接客' : outdated ? '舊版本，點一下部署最新程式碼' : '已是最新版本'}
            disabled={deploying || !outdated} onClick={() => data.onDeploy([i])}>
            {deploying ? `🚀${Math.ceil(m.deploy_left)}` : `${outdated ? '⬆' : ''}${tiers}`}
          </button>
        );
      })}
      {stale.length > 0 && <button style={{ ...chip, background: '#ffd666' }} title="所有舊版本機器一起部署，期間不接客" onClick={() => data.onDeploy(stale)}>🚀全部</button>}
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
    label: c.traffic_type && (c.traffic_type === 'read' ? '📖 讀' : '✏️ 寫'),
    style: { stroke: '#d4c4b0', strokeWidth: 6, strokeLinecap: 'round' },
    labelStyle: { fill: INK, fontFamily: FONT, fontSize: 12 }, labelBgStyle: { fill: '#fff', stroke: INK, strokeWidth: 1.5 }, labelBgPadding: [6, 3], labelBgBorderRadius: 8,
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
      id: c.id, type: 'cute', position: { x: NODE_POS[c.id].x, y: NODE_POS[c.id].y }, data: {},
    }));
  }, [design, setNodes]);

  // 組件增減時重新取景，避免新組件跑出畫面
  useEffect(() => {
    const id = setTimeout(() => fitView({ padding: 0.3, maxZoom: 1, duration: 300 }), 50);
    return () => clearTimeout(id);
  }, [nodes.length, fitView]);

  // 把引擎狀態（表情、負載、台數）掛到節點上
  const liveNodes = useMemo(() => {
    const unhappy = Object.values(ui?.profiles ?? {}).some((p) => p.drop_rps > 0.01);
    return nodes.map((n) => {
      const stat = ui?.nodes?.find((x) => x.id === n.id);
      const count = n.id === 's' ? arch.servers : n.id === 'db' ? arch.dbs : 1;
      return {
        ...n, data: {
          stat, count, size: n.id === 's' ? arch.size : null, mood: moodOf(stat, n.id === 'u', unhappy),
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
      const w = n.measured?.width ?? 120;
      return { x: (p.x + w / 2) * vp.zoom + vp.x, y: (p.y + 52) * vp.zoom + vp.y, hw: (w / 2) * vp.zoom }; // y 對齊 handle 高度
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

      // 3. 繪圖：Q 版小圓仔（粗描邊、會跳、有眼睛），同顏色批次畫成一個 path，數萬顆也撐得住
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const zoom = getViewport().zoom, rad = 5.5 * zoom;
      const centers = { u: center('u') };
      for (const n of res.nodes) centers[n.id] = center(n.id);

      const withEyes = dots.length < EYES_MAX_DOTS;
      const waitIdx = {};
      const batches = {};
      const eyes = []; // x, y, 看的方向
      const parcels = []; // 拿到資料折返的點，頭上頂著小包裹
      for (const d of dots) {
        let x, y, alpha = 1, color = d.color, dir = d.returning ? -1 : 1;
        if (d.state === 'hop') {
          const a = centers[d.from], b = centers[d.to];
          if (!a || !b) continue;
          const k = Math.min(1, d.t / (d.returning ? RETURN_HOP_SEC : HOP_SEC));
          const ax = a.x + (d.returning ? -a.hw : a.hw), bx = b.x + (d.returning ? b.hw : -b.hw);
          x = ax + (bx - ax) * k;
          y = a.y + (b.y - a.y) * k + (d.jitter - 0.5) * 10 * zoom - Math.abs(Math.sin(now / 90 + d.jitter * 6)) * 5 * zoom; // 蹦蹦跳
        } else if (d.state === 'inside') {
          // 在節點裡：從入口往下穿過肚子再到出口（回應則反方向）
          const p = centers[d.at];
          if (!p) continue;
          const k = Math.min(1, d.t / d.dur);
          x = p.x + (d.returning ? 1 - 2 * k : 2 * k - 1) * p.hw;
          y = p.y + Math.sin(k * Math.PI) * 34 * zoom;
        } else if (d.state === 'queue') {
          const p = centers[d.at];
          if (!p) continue;
          const i = (waitIdx[d.at] = (waitIdx[d.at] ?? 0) + 1); // 排隊：在節點門口擠成一團、原地踏步
          const ang = i * 2.4, r = (8 + Math.sqrt(i) * 7) * zoom;
          x = p.x - p.hw - 18 * zoom + Math.cos(ang) * r * 0.6;
          y = p.y + Math.sin(ang) * r - Math.abs(Math.sin(now / 120 + i)) * 2 * zoom;
          dir = 1;
        } else if (d.state === 'dead') {
          const p = centers[d.at];
          if (!p) continue;
          x = p.x - p.hw - 18 * zoom + (d.jitter - 0.5) * 40 * zoom + d.t * 20 * zoom;
          y = p.y + (d.t / 0.7) ** 2 * 70 * zoom - Math.sin((d.t / 0.7) * Math.PI) * 20 * zoom; // 被彈飛
          alpha = Math.max(0, 1 - d.t / 0.7);
          color = '#ff7875';
          dir = 0;
        } else continue;
        const key = `${color}|${alpha.toFixed(1)}`;
        (batches[key] ??= []).push(x, y);
        if (withEyes && alpha > 0.5) eyes.push(x, y, dir);
        if (d.returning && d.state === 'hop') parcels.push(x, y - rad - 3 * zoom);
      }
      ctx.lineWidth = 1.6 * zoom;
      ctx.strokeStyle = INK;
      for (const [key, pts] of Object.entries(batches)) {
        const [color, alpha] = key.split('|');
        ctx.globalAlpha = +alpha;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i += 2) { ctx.moveTo(pts[i] + rad, pts[i + 1]); ctx.arc(pts[i], pts[i + 1], rad, 0, Math.PI * 2); }
        ctx.fill();
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = INK;
      ctx.beginPath();
      for (let i = 0; i < eyes.length; i += 3) {
        const ex = eyes[i] + eyes[i + 2] * 1.2 * zoom, ey = eyes[i + 1] - 0.8 * zoom, er = 1.1 * zoom, gap = 2.2 * zoom;
        ctx.moveTo(ex - gap + er, ey); ctx.arc(ex - gap, ey, er, 0, Math.PI * 2);
        ctx.moveTo(ex + gap + er, ey); ctx.arc(ex + gap, ey, er, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.fillStyle = '#ffd43b';
      ctx.beginPath();
      for (let i = 0; i < parcels.length; i += 2) ctx.rect(parcels[i] - 3 * zoom, parcels[i + 1] - 3 * zoom, 6 * zoom, 5 * zoom);
      ctx.fill();
      ctx.stroke();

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
  // 貼紙風按鈕：粗描邊 + 下方實心陰影
  const btn = { padding: '5px 12px', background: '#fff', color: INK, border: `2.5px solid ${INK}`, borderRadius: 14, boxShadow: `0 3px 0 ${INK}`, cursor: 'pointer', fontFamily: FONT, fontSize: 14 };
  const pill = { padding: '4px 12px', background: '#fff', border: `2px solid ${INK}`, borderRadius: 14 };
  const set = (patch) => setArch((a) => ({ ...a, ...patch }));
  const over = ui && ui.status !== 'running';
  const has = (type) => levelInfo?.components.includes(type); // 只顯示本關開放的組件
  const stepper = (label, value, onDec, onInc) => (
    <span style={{ ...pill, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {label} ×{value}
      <button style={{ ...btn, padding: '0 8px', boxShadow: 'none' }} onClick={onDec}>−</button>
      <button style={{ ...btn, padding: '0 8px', boxShadow: 'none' }} onClick={onInc}>+</button>
    </span>
  );
  const toggle = (label, on, onChange) => (
    <button style={{ ...btn, background: on ? '#b7eb8f' : '#fff' }} onClick={() => onChange(!on)}>{on ? '✔' : '＋'} {label}</button>
  );

  return (
    <div style={{ height: '100vh', width: '100vw', display: 'flex', flexDirection: 'column', background: '#fdf6ec', color: INK, fontFamily: FONT, fontSize: 14 }}>
      <div style={{ padding: '10px 14px', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', background: '#ffe7ba', borderBottom: `3px solid ${INK}` }}>
        <b style={{ fontSize: 18 }}>🏡 {levelInfo?.title ?? '載入中…'}</b>
        <span style={pill}>⏱ {(ui?.t ?? 0).toFixed(0)} / {levelInfo?.duration_sec ?? '-'} 秒</span>
        <button style={{ ...btn, background: paused ? '#95de64' : '#fff' }} disabled={over} onClick={() => { setPaused((p) => !p); setBanner(null); }}>{paused ? '▶ 繼續' : '⏸ 暫停'}</button>
        {[1, 2, 4].map((s) => <button key={s} style={{ ...btn, background: speed === s ? '#ffd666' : '#fff' }} onClick={() => setSpeed(s)}>{s}×</button>)}
        <button style={btn} onClick={restart}>↺ 重來</button>
        <span style={{ width: 2, alignSelf: 'stretch', background: INK, opacity: 0.3 }} />
        {has('WEB_SERVER') && Object.entries(SIZES).map(([k, v]) => (
          <button key={k} style={{ ...btn, background: arch.size === k ? '#ffd666' : '#fff' }} disabled={over}
            title={`每秒 ${v.qps} 個請求，$${v.cost.toFixed(2)}/秒；遊戲開始後換規格要停機`} onClick={() => set({ size: k })}>
            🖥️ {k} <small>{v.qps}/秒 ${v.cost.toFixed(2)}</small>
          </button>
        ))}
        {has('LOAD_BALANCER') && stepper('🖥️ 台數', arch.servers, () => set({ servers: Math.max(1, arch.servers - 1) }), () => set({ servers: arch.servers + 1 }))}
        {has('CACHE') && toggle('⚡ 快取', arch.cache, (v) => set({ cache: v }))}
        {has('DATABASE') && toggle('🗄️ 資料庫', arch.db, (v) => set({ db: v }))}
        {arch.db && stepper('🗄️', arch.dbs, () => set({ dbs: Math.max(1, arch.dbs - 1) }), () => set({ dbs: arch.dbs + 1 }))}
        <span style={{ width: 2, alignSelf: 'stretch', background: INK, opacity: 0.3 }} />
        {(ui?.profile_def ?? []).map((p) => { // 花錢請工程師升級某類請求的程式碼；買了要部署到伺服器才生效
          const cur = tierOf(ui.code, p.id), next = NEXT_TIER[cur];
          return (
            <button key={p.id} style={{ ...btn, background: TIERS[cur].color }} disabled={!next || over}
              title={next ? `請${TIERS[next].name}重寫「${p.name}」：處理更快，買完要部署` : '已是最好的程式碼'}
              onClick={() => setErr(window.goSimBuyCode(p.id, next) ?? '')}>
              👷 {p.name}：{TIERS[cur].short}{next ? ` → ${TIERS[next].short} $${TIERS[next].price - TIERS[cur].price}` : ' ✔'}
            </button>
          );
        })}
      </div>
      <div style={{ padding: '8px 14px', display: 'flex', gap: 10, flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums', borderBottom: `2px dashed ${INK}55` }}>
        {(ui?.profile_def ?? []).map((p) => {
          const s = ui.profiles[p.id];
          return (
            <span key={p.id} style={pill}>
              <span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 6, background: p.color, border: `2px solid ${INK}`, verticalAlign: -1 }} /> {p.name}：
              ✅ {s.done_rps.toFixed(1)}/秒 · <span style={{ color: s.drop_rps > 0.01 ? '#f5222d' : undefined }}>💥 {s.drop_rps.toFixed(1)}/秒</span> · 🐢 {s.avg_latency_ms.toFixed(0)}ms
            </span>
          );
        })}
        {ui && (() => { // 口碑：滿意度越高，之後來的人越多
          const sat = ui.satisfaction, g = ui.growth_rps;
          return (
            <span style={{ ...pill, background: sat > 0.95 ? '#d9f7be' : sat > 0.7 ? '#fff1b8' : '#ffccc7' }}>
              {sat > 0.95 ? '😍' : sat > 0.7 ? '😐' : '😡'} 滿意度 {(sat * 100).toFixed(0)}% · 人潮 {g > 0.005 ? '📈' : g < -0.005 ? '📉' : '➖'} {g >= 0 ? '+' : ''}{g.toFixed(2)}/秒
            </span>
          );
        })()}
        <span style={pill}>💰 ${ui?.cost_per_sec?.toFixed(2) ?? '0.00'}/秒 · 已花 ${ui?.spent?.toFixed(1) ?? '0'}</span>
        <span style={{ ...pill, opacity: 0.6 }}>畫面上 {ui?.dots ?? 0} 隻 · 1 隻 = {ui?.scale ?? 1} 請求</span>
        {ui?.meteor && <b style={{ ...pill, background: '#ff7875', color: '#fff' }}>☄️ 隕石來襲！</b>}
      </div>
      {err && <div style={{ padding: 8, background: '#ffccc7', borderBottom: `2px solid ${INK}` }}>⚠️ {err}</div>}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <div ref={wrapRef} style={{ flex: 1, position: 'relative' }}>
          <ReactFlow nodes={liveNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} fitView fitViewOptions={{ padding: 0.3, maxZoom: 1 }} proOptions={{ hideAttribution: true }}>
            <Background color="#e8d8c3" gap={22} size={3} />
          </ReactFlow>
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
          {banner && !over && (
            <div style={{ position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', maxWidth: 520, padding: '14px 20px', borderRadius: 22, background: banner.meteor ? '#ffccc7' : '#fff', border: `3px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}>
              <div style={{ fontSize: 17, marginBottom: 6 }}>{banner.meteor ? '' : '📣 '}{banner.message}</div>
              {banner.rules.map((r) => <div key={r} style={{ margin: '4px 0' }}>📝 新需求：<b>{r}</b></div>)}
              {paused ? <div style={{ marginTop: 8, opacity: 0.7 }}>調整好架構後按「▶ 繼續」</div>
                : <button style={{ ...btn, marginTop: 8 }} onClick={() => setBanner(null)}>知道了！</button>}
              <div style={{ position: 'absolute', bottom: -14, left: 40, width: 20, height: 20, background: banner.meteor ? '#ffccc7' : '#fff', borderRight: `3px solid ${INK}`, borderBottom: `3px solid ${INK}`, transform: 'rotate(45deg)' }} />
            </div>
          )}
          {over && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: '#fdf6ecaa' }}>
              <div style={{ padding: '24px 36px', borderRadius: 26, background: ui.status === 'won' ? '#fff1b8' : '#ffccc7', border: `3px solid ${INK}`, boxShadow: `0 6px 0 ${INK}`, textAlign: 'center', maxWidth: 420 }}>
                <div style={{ fontSize: 30 }}>{ui.status === 'won' ? '🎉 過關！' : '😵 失敗了…'}</div>
                {ui.status === 'won' && <div style={{ fontSize: 34, margin: '6px 0' }}>{'⭐'.repeat(ui.stars)}{'☆'.repeat(3 - ui.stars)}</div>}
                <div style={{ margin: '10px 0' }}>{ui.status === 'won' ? `總花費 $${ui.spent.toFixed(1)}` : ui.fail_reason}</div>
                <button style={btn} onClick={restart}>↺ 再玩一次</button>
              </div>
            </div>
          )}
        </div>
        <div style={{ width: 290, borderLeft: `3px solid ${INK}`, padding: 12, overflowY: 'auto', background: '#fff8f0' }}>
          <b style={{ fontSize: 16 }}>📋 需求清單（全部都要做到！）</b>
          {(ui?.rules ?? []).map((r) => (
            <div key={r.id} style={{ margin: '10px 0', padding: '8px 10px', borderRadius: 14, border: `2.5px solid ${INK}`, boxShadow: `0 3px 0 ${INK}`, background: r.ok ? '#d9f7be' : '#ffccc7' }}>
              <div>{r.ok ? '😊' : '😣'} {r.text}</div>
              <div style={{ opacity: 0.65, fontSize: 12 }}>{r.detail}</div>
              {!r.ok && (
                <div style={{ marginTop: 4, height: 8, borderRadius: 8, background: '#fff', border: `2px solid ${INK}`, overflow: 'hidden' }}>
                  <div style={{ width: `${(r.grace_left / (levelInfo?.grace_sec || 1)) * 100}%`, height: '100%', background: '#ff7875' }} />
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
