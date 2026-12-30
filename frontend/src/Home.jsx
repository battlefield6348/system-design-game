// 首頁：關卡（進選關地圖，照進度解鎖）與經典題（元件全開、事件隨機、自由選）兩區。規格見 DESIGN_MODES.md。
import { useEffect, useState } from 'react';
import { loadLevels, bestStars, campaignProgress } from './game';
import { Glyph, Garden, Stars } from './Glyph';
import { NODE_W, CY, geo } from './theme';
import './game.css';
import './Home.css';

export default function Home() {
  const [levels, setLevels] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { loadLevels().then(setLevels, (e) => setErr(`WASM 載入失敗：${e}`)); }, []);
  const best = bestStars();
  const chapters = campaignProgress(levels ?? []), done = chapters.filter((l) => l.stars).length, current = chapters.find((l) => l.current);
  const parts = [...new Set(chapters.flatMap((l) => l.components))].filter((t) => t !== 'TRAFFIC_SOURCE');
  return (
    <div className="home">
      <Garden />
      <main>
      <h1>系統設計遊戲</h1>
      {err && <p role="alert" className="home-err">⚠ {err}</p>}
      {!levels && !err && <p className="home-muted">載入中…</p>}
      {levels && (
        <>
          <section>
            <h2>關卡</h2>
            <p className="home-muted">從最簡單的架構開始，每章教一種新元件，以及它能應付的突發狀況。</p>
            <a className="home-campaign" href="?map">
              <span className="home-icons">{parts.map((t) => { const g = geo(t, 'M'); return <svg key={t} width="48" height="48" viewBox={`${NODE_W / 2 - g.w / 2 - 6} ${CY - g.h / 2 - 6} ${g.w + 12} ${g.h + 16}`} aria-hidden="true"><Glyph type={t} g={g} size="M" flat /></svg>; })}</span>
              <span className="home-progress">
                <b>{current ? current.title : '目前的關卡全部通過了'}</b>
                <span className="home-muted">已通過 {done} / {chapters.length} 章</span>
              </span>
              <span className="g-btn primary">{!done ? '開始' : current ? '繼續' : '選關'} →</span>
            </a>
          </section>
          <section>
            <h2>經典題</h2>
            <p className="home-muted">自由選擇系統設計題目，所有元件一開始就能用，突發事件每場都不一樣。</p>
            <div className="home-cards">
              {levels.filter((l) => l.mode === 'classic').map((l) => (
                <a key={l.id} href={`?level=${l.id}`}>
                  <b>{l.title}</b>
                  <span>{l.summary}</span>
                  <span className="home-meta"><span>{Math.round(l.duration_sec / 60)} 分鐘</span><Stars n={best[l.id] ?? 0} /></span>
                </a>
              ))}
            </div>
          </section>
        </>
      )}
      </main>
    </div>
  );
}
