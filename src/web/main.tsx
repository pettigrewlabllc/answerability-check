import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

// ?look=a|b|c previews a look option; nothing is stored.
const look = new URLSearchParams(location.search).get('look');
if (look && /^[abc]$/.test(look)) document.documentElement.dataset.look = look;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
