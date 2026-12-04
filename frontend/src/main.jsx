import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import DotsPrototype from './DotsPrototype.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {new URLSearchParams(location.search).has('legacy') ? <App /> : <DotsPrototype />}
  </StrictMode>,
)
