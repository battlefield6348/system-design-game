import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import DotsPrototype from './DotsPrototype.jsx'
import Home from './Home.jsx'
import LevelMap from './LevelMap.jsx'

const query = new URLSearchParams(location.search)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {query.has('legacy') ? <App /> : query.has('level') ? <DotsPrototype /> : query.has('map') ? <LevelMap /> : <Home />}
  </StrictMode>,
)
