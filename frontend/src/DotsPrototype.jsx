// v2 原型：Go 引擎 (goSim*) 計算流量，每顆圓點 = 一次請求。用 ?proto=dots 開啟。規格見 DESIGN_V2.md。
import { useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Background, useNodesState, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const LEVEL_ID = 'blog';
const MAX_DOTS = 20000; // 超過才合併成「1 點 = N 請求」
const HOP_SEC = 0.25; // 圓點在線上移動的模擬秒數（純視覺）
const RETURN_HOP_SEC = 0.15;

const NODE_POS = {
  u: { x: 0, y: 150, label: '👥 使用者' },
  s: { x: 260, y: 150, label: '🖥️ 網頁伺服器' },
  c: { x: 540, y: 30, label: '⚡ 快取' },
  db: { x: 540, y: 270, label: '🗄️ 資料庫' },
};

// 玩家的架構選擇 → 引擎吃的 Design JSON
function buildDesign(a) {
  const comps = [
    { id: 'u', type: 'TRAFFIC_SOURCE' },
    { id: 's', type: 'WEB_SERVER', properties: { instances: a.servers } },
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
  const [arch, setArch] = useState({ servers: 1, cache: false, db: false, dbs: 1 });
  const design = useMemo(() => buildDesign(arch), [arch]);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const edges = useMemo(() => design.connections.map((c) => ({
    id: `${c.from_id}-${c.to_id}`, source: c.from_id, target: c.to_id, type: 'straight',
    label: c.traffic_type, style: { stroke: '#445' }, labelStyle: { fill: '#889' }, labelBgStyle: { fill: '#0f1220' },
  })), [design]);
  const { getInternalNode, getViewport } = useReactFlow();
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
      id: c.id, position: { x: NODE_POS[c.id].x, y: NODE_POS[c.id].y },
      sourcePosition: 'right', targetPosition: 'left', data: { label: NODE_POS[c.id].label },
    }));
  }, [design, setNodes]);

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
      const w = n.measured?.width ?? 150, h = n.measured?.height ?? 40;
      return { x: (p.x + w / 2) * vp.zoom + vp.x, y: (p.y + h / 2) * vp.zoom + vp.y, hw: (w / 2) * vp.zoom };
    };
    const dropProb = (node) => {
      const ns = res.nodes.find((n) => n.id === node);
      return ns && ns.in_rps > 0 ? ns.drop_rps / ns.in_rps : 0;
    };

    // 依引擎結果決定一顆點抵達節點後的命運：被丟棄，或停留「節點延遲」那麼久（積壓越多停越久 → 自然擠成一團）
    const arrive = (d, node) => {
      d.path.push(node);
      if (Math.random() < dropProb(node)) { Object.assign(d, { state: 'dead', at: node, t: 0 }); return; }
      const ns = res.nodes.find((n) => n.id === node);
      Object.assign(d, { state: 'wait', at: node, t: 0, wait: (ns?.latency_ms ?? 0) / 1000 });
    };
    // 離開節點：依各出線流量比例往下走，或在此完成（例如快取命中）後折返
    const leave = (d) => {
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
            dots.push({ profile: p.id, color: p.color, path: ['u'], returning: false, jitter: Math.random(), state: 'wait', at: 'u', t: 0, wait: 0 });
          }
        }
        // 2. 推進每顆點
        for (const d of dots) {
          d.t += dt;
          if (d.state === 'wait' && d.t >= d.wait) leave(d);
          else if (d.state === 'hop' && d.t >= (d.returning ? RETURN_HOP_SEC : HOP_SEC)) {
            if (!d.returning) arrive(d, d.to);
            else {
              d.path.pop();
              if (!d.path.length) d.state = 'done';
              else Object.assign(d, { from: d.to, to: d.path[d.path.length - 1], t: 0 });
            }
          }
        }
        dots = dots.filter((d) => d.state !== 'done' && !(d.state === 'dead' && d.t > 0.7));
      }

      // 3. 繪圖：同顏色批次畫成一個 path，數萬顆也撐得住
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const zoom = getViewport().zoom, rad = 3.5 * zoom;
      const centers = { u: center('u') };
      for (const n of res.nodes) centers[n.id] = center(n.id);

      for (const n of res.nodes) { // 負載條：使用率或積壓，取大者
        const p = centers[n.id];
        if (!p || !n.max_queue) continue;
        const load = Math.min(1, n.backlog / n.max_queue);
        const util = n.capacity ? Math.min(1, n.in_rps / n.capacity) : 0;
        ctx.fillStyle = '#222';
        ctx.fillRect(p.x - 40 * zoom, p.y + 26 * zoom, 80 * zoom, 5 * zoom);
        ctx.fillStyle = load > 0.5 ? '#ff4d4f' : util > 0.8 ? '#faad14' : '#52c41a';
        ctx.fillRect(p.x - 40 * zoom, p.y + 26 * zoom, 80 * zoom * Math.max(load, util), 5 * zoom);
      }

      const waitIdx = {};
      const batches = {};
      for (const d of dots) {
        let x, y, alpha = 1, color = d.color;
        if (d.state === 'hop') {
          const a = centers[d.from], b = centers[d.to];
          if (!a || !b) continue;
          const k = Math.min(1, d.t / (d.returning ? RETURN_HOP_SEC : HOP_SEC));
          const ax = a.x + (d.returning ? -a.hw : a.hw), bx = b.x + (d.returning ? b.hw : -b.hw);
          x = ax + (bx - ax) * k;
          y = a.y + (b.y - a.y) * k + (d.jitter - 0.5) * 8 * zoom;
        } else if (d.state === 'wait') {
          const p = centers[d.at];
          if (!p) continue;
          const i = (waitIdx[d.at] = (waitIdx[d.at] ?? 0) + 1); // 排隊：在節點左側擠成一團
          const ang = i * 2.4, r = (6 + Math.sqrt(i) * 5) * zoom;
          x = p.x - p.hw - 14 * zoom + Math.cos(ang) * r * 0.6 + Math.sin(now / 60 + i) * zoom;
          y = p.y + Math.sin(ang) * r;
        } else if (d.state === 'dead') {
          const p = centers[d.at];
          if (!p) continue;
          x = p.x - p.hw - 14 * zoom + (d.jitter - 0.5) * 30 * zoom;
          y = p.y + (d.t / 0.7) * 50 * zoom;
          alpha = Math.max(0, 1 - d.t / 0.7);
          color = '#ff4d4f';
        } else continue;
        const key = `${color}|${d.returning ? 1 : 0}|${alpha.toFixed(1)}`;
        (batches[key] ??= []).push(x, y);
      }
      for (const [key, pts] of Object.entries(batches)) {
        const [color, ret, alpha] = key.split('|');
        ctx.globalAlpha = +alpha;
        ctx.fillStyle = color;
        if (ret === '1') { ctx.shadowColor = '#7fffb0'; ctx.shadowBlur = 8; } // 帶著資料回來
        ctx.beginPath();
        for (let i = 0; i < pts.length; i += 2) { ctx.moveTo(pts[i] + rad, pts[i + 1]); ctx.arc(pts[i], pts[i + 1], rad, 0, Math.PI * 2); }
        ctx.fill();
        ctx.shadowBlur = 0;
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
  const btn = { padding: '5px 10px', background: '#2a2f45', color: '#fff', border: '1px solid #445', borderRadius: 6, cursor: 'pointer' };
  const set = (patch) => setArch((a) => ({ ...a, ...patch }));
  const over = ui && ui.status !== 'running';

  return (
    <div style={{ height: '100vh', width: '100vw', display: 'flex', flexDirection: 'column', background: '#0f1220', color: '#ddd', fontFamily: 'sans-serif', fontSize: 14 }}>
      <div style={{ padding: 10, display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid #223' }}>
        <b>{levelInfo?.title ?? '載入中…'}</b>
        <span>⏱ {(ui?.t ?? 0).toFixed(0)} / {levelInfo?.duration_sec ?? '-'} 秒</span>
        <button style={btn} disabled={over} onClick={() => { setPaused((p) => !p); setBanner(null); }}>{paused ? '▶ 繼續' : '⏸ 暫停'}</button>
        {[1, 2, 4].map((s) => <button key={s} style={{ ...btn, background: speed === s ? '#3d4a7a' : btn.background }} onClick={() => setSpeed(s)}>{s}×</button>)}
        <button style={btn} onClick={restart}>↺ 重新開始</button>
        <span style={{ borderLeft: '1px solid #334', paddingLeft: 14 }}>網頁伺服器 ×{arch.servers} <button style={btn} onClick={() => set({ servers: Math.max(1, arch.servers - 1) })}>−</button> <button style={btn} onClick={() => set({ servers: arch.servers + 1 })}>+</button></span>
        <label><input type="checkbox" checked={arch.cache} onChange={(e) => set({ cache: e.target.checked })} /> 快取</label>
        <label><input type="checkbox" checked={arch.db} onChange={(e) => set({ db: e.target.checked })} /> 資料庫</label>
        {arch.db && <span>資料庫 ×{arch.dbs} <button style={btn} onClick={() => set({ dbs: Math.max(1, arch.dbs - 1) })}>−</button> <button style={btn} onClick={() => set({ dbs: arch.dbs + 1 })}>+</button></span>}
      </div>
      <div style={{ padding: '6px 10px', display: 'flex', gap: 18, flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums', borderBottom: '1px solid #223' }}>
        {(ui?.profile_def ?? []).map((p) => {
          const s = ui.profiles[p.id];
          return <span key={p.id}><span style={{ color: p.color }}>●</span> {p.name} {p.path}：完成 {s.done_rps.toFixed(1)}/秒 · <span style={{ color: s.drop_rps > 0.01 ? '#ff4d4f' : undefined }}>丟棄 {s.drop_rps.toFixed(1)}/秒</span> · {s.avg_latency_ms.toFixed(0)} 毫秒</span>;
        })}
        <span>💰 ${ui?.cost_per_sec?.toFixed(2) ?? '0.00'}/秒 · 已花 ${ui?.spent?.toFixed(1) ?? '0'}</span>
        <span style={{ color: '#889' }}>畫面上 {ui?.dots ?? 0} 顆點 · 1 點 = {ui?.scale ?? 1} 請求</span>
        {ui?.meteor && <b style={{ color: '#ff7875' }}>☄️ 隕石進行中</b>}
      </div>
      {err && <div style={{ padding: 8, background: '#5c1a1a' }}>⚠️ {err}</div>}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <div ref={wrapRef} style={{ flex: 1, position: 'relative' }}>
          <ReactFlow nodes={nodes} edges={edges} onNodesChange={onNodesChange} fitView colorMode="dark">
            <Background />
          </ReactFlow>
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
          {banner && !over && (
            <div style={{ position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', maxWidth: 520, padding: '14px 18px', borderRadius: 10, background: banner.meteor ? '#5c1a1aee' : '#1d2440ee', border: `1px solid ${banner.meteor ? '#ff4d4f' : '#445'}` }}>
              <div style={{ fontSize: 16, marginBottom: 6 }}>{banner.message}</div>
              {banner.rules.map((r) => <div key={r}>📋 新需求：{r}</div>)}
              {paused ? <div style={{ marginTop: 8, color: '#aab' }}>調整架構後按「▶ 繼續」</div>
                : <button style={{ ...btn, marginTop: 8 }} onClick={() => setBanner(null)}>知道了</button>}
            </div>
          )}
          {over && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: '#000a' }}>
              <div style={{ padding: 24, borderRadius: 12, background: '#1d2440', textAlign: 'center', maxWidth: 420 }}>
                <div style={{ fontSize: 28 }}>{ui.status === 'won' ? `🎉 過關 ${'⭐'.repeat(ui.stars)}` : '💥 失敗'}</div>
                <div style={{ margin: '10px 0' }}>{ui.status === 'won' ? `總花費 $${ui.spent.toFixed(1)}` : ui.fail_reason}</div>
                <button style={btn} onClick={restart}>↺ 重新開始</button>
              </div>
            </div>
          )}
        </div>
        <div style={{ width: 280, borderLeft: '1px solid #223', padding: 10, overflowY: 'auto' }}>
          <b>📋 目前需求（全部都要符合）</b>
          {(ui?.rules ?? []).map((r) => (
            <div key={r.id} style={{ margin: '8px 0', padding: 8, borderRadius: 6, background: r.ok ? '#16301f' : '#3a1515' }}>
              <div>{r.ok ? '✅' : '❌'} {r.text}</div>
              <div style={{ color: '#99a', fontSize: 12 }}>{r.detail}</div>
              {!r.ok && <div style={{ color: '#ff7875', fontSize: 12 }}>寬限剩 {r.grace_left.toFixed(1)} 秒</div>}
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
