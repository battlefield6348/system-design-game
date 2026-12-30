// 選關地圖：關卡沿著管線排開，過了一關才開下一關。規格見 DESIGN_MODES.md。
import { Fragment, useEffect, useState } from 'react';
import { loadLevels, campaignProgress } from './game';
import { Glyph, Garden, Stars } from './Glyph';
import { NODE_W, CY, geo } from './theme';
import './game.css';
import './Home.css';

export default function LevelMap() {
  const [levels, setLevels] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { loadLevels().then((all) => setLevels(campaignProgress(all)), (e) => setErr(`WASM 載入失敗：${e}`)); }, []);
  return (
    <div className="home">
      <Garden />
      <main>
        <a className="g-btn" href="./">← 首頁</a>
        <h1 style={{ marginTop: 18 }}>關卡</h1>
        <p className="home-muted">每章教一種新元件，過關後開放下一章。</p>
        {err && <p role="alert" className="home-err">⚠ {err}</p>}
        {!levels && !err && <p className="home-muted">載入中…</p>}
        {levels && (
          <ol className="map">
            {levels.map((l, i) => {
              const seen = levels.slice(0, i).flatMap((x) => x.components);
              const icon = l.components.find((t) => t !== 'TRAFFIC_SOURCE' && !seen.includes(t)) ?? 'WEB_SERVER'; // 這章新教的元件
              const g = geo(icon, 'M');
              const body = (
                <>
                  <svg width="96" height="96" viewBox={`${NODE_W / 2 - 64} ${CY - 64} 128 128`} aria-hidden="true"><Glyph type={icon} g={g} size="M" /></svg>
                  <span className="map-label">
                    <b>{l.title}</b>
                    <span>{l.locked ? `🔒 先通過「${levels[i - 1].title.split('：')[0]}」` : l.summary}</span>
                    <span className="home-meta"><span>{Math.round(l.duration_sec / 60)} 分鐘</span><Stars n={l.stars} /></span>
                    {l.current && <span className="g-btn primary">開始</span>}
                  </span>
                </>
              );
              return (
                <Fragment key={l.id}>
                  {i > 0 && <li aria-hidden="true" className={`map-pipe ${l.locked ? 'locked' : ''}`}><svg viewBox="0 0 60 90" preserveAspectRatio="none"><path d={i % 2 ? 'M0,10 C30,10 30,80 60,80' : 'M0,80 C30,80 30,10 60,10'} /></svg></li>}
                  <li className={`map-stop ${i % 2 ? 'low' : ''} ${l.locked ? 'locked' : ''} ${l.current ? 'current' : ''}`}>
                    {l.locked ? <div aria-disabled="true">{body}</div> : <a href={`?level=${l.id}`} aria-current={l.current ? 'step' : undefined}>{body}</a>}
                  </li>
                </Fragment>
              );
            })}
          </ol>
        )}
      </main>
    </div>
  );
}
