import { useEffect, useState } from 'react';
import type { View } from './views';

// ---- URLs: / landing, /login, /app/... the signed-in app ----

const NAV_EVENT = 'baes:navigate';

/** Changes the URL without reloading; every usePath() re-renders. */
export function go(path: string, { replace = false } = {}) {
  if (path === window.location.pathname) return;
  if (replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function usePath() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener('popstate', update);
    window.addEventListener(NAV_EVENT, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(NAV_EVENT, update);
    };
  }, []);
  return path;
}

export const isAppPath = (path: string) => path === '/app' || path.startsWith('/app/');

export function viewToPath(view: View): string {
  switch (view.type) {
    case 'library':
      return '/app';
    case 'album':
    case 'artist':
    case 'playlist':
      return `/app/${view.type}/${encodeURIComponent(view.id)}`;
    case 'liked':
    case 'admin':
      return `/app/${view.type}`;
  }
}

/** The view for an /app path; anything unknown is the library. */
export function pathToView(path: string): View {
  const [, , type, id] = path.replace(/\/+$/, '').split('/');
  if ((type === 'album' || type === 'artist' || type === 'playlist') && id) {
    return { type, id: decodeURIComponent(id) };
  }
  if (type === 'liked' || type === 'admin') return { type };
  return { type: 'library' };
}
