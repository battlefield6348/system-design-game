// 首頁：關卡（依章節學）與經典題（元件全開、事件隨機）兩區。規格見 DESIGN_MODES.md。
import { useEffect, useState } from 'react';
import { loadLevels, bestStars } from './game';
import { Glyph, Garden } from './Glyph';
import { NODE_W, CY, geo } from './theme';
import './game.css';
import './Home.css';

const SECTIONS = [
  { mode: 'campaign', title: '關卡', text: '從最簡單的架構開始，每章教一種新元件，以及它能應付的突發狀況。建議照順序玩。' },
  { mode: 'classic', title: '經典題', text: '自由選擇系統設計題目，所有元件一開始就能用，突發事件每場都不一樣。' },
];

export default function Home() {
  const [levels, setLevels] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { loadLevels().then(setLevels, (e) => setErr(`WASM 載入失敗：${e}`)); }, []);
  const best = bestStars();
  return (
    <div className="home">
      <Garden />
      <main>
      <h1>系統設計遊戲</h1>
      {err && <p role="alert" className="home-err">⚠ {err}</p>}
      {!levels && !err && <p className="home-muted">載入中…</p>}
      {levels && SECTIONS.map((sec) => (
        <section key={sec.mode}>
          <h2>{sec.title}</h2>
          <p className="home-muted">{sec.text}</p>
          <div className="home-cards">
            {levels.filter((l) => l.mode === sec.mode).map((l) => {
              const stars = best[l.id] ?? 0;
              return (
                <a key={l.id} href={`?level=${l.id}`}>
                  <span className="home-icons">{l.components.filter((t) => t !== 'TRAFFIC_SOURCE').map((t) => { const g = geo(t, 'M'); return <svg key={t} width="40" height="40" viewBox={`${NODE_W / 2 - g.w / 2 - 6} ${CY - g.h / 2 - 6} ${g.w + 12} ${g.h + 16}`} aria-hidden="true"><Glyph type={t} g={g} size="M" flat /></svg>; })}</span>
                  <b>{l.title}</b>
                  <span>{l.summary}</span>
                  <span className="home-meta">
                    <span>{Math.round(l.duration_sec / 60)} 分鐘</span>
                    <span role="img" aria-label={stars ? `最佳 ${stars} 顆星` : '尚未過關'} className="home-stars">{'★'.repeat(stars)}<i>{'★'.repeat(3 - stars)}</i></span>
                  </span>
                </a>
              );
            })}
          </div>
        </section>
      ))}
      </main>
    </div>
  );
}
