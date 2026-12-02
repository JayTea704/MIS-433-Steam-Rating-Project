import { API_BASE } from './config.js';

async function call(path, options) {
  if (API_BASE.includes('YOUR-SUBDOMAIN')) throw new Error('The site is not connected to its API yet. Set API_BASE in docs/js/config.js (see SETUP.md).');
  let r;
  try { r = await fetch(`${API_BASE}${path}`, options); } catch { throw new Error('Could not reach the API. Check your connection and try again.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `The API returned HTTP ${r.status}.`);
  return data;
}
const get = (path, params) => call(params ? `${path}?${new URLSearchParams(params)}` : path);

export const api = {
  health: () => get('/api/health'),
  search: (q) => get('/api/search', { q }),
  app: (id) => get(`/api/app/${id}`),
  tags: (id) => get(`/api/tags/${id}`),
  summary: (id) => get(`/api/summary/${id}`),
  reviews: (id, params) => get(`/api/reviews/${id}`, params),
  history: (id) => get(`/api/history/${id}`),
  players: (id) => get(`/api/players/${id}`).then((d) => d.player_count),
  steamspy: (id) => get(`/api/steamspy/${id}`),
  charts: () => get('/api/charts'),
  rawg: (name) => get('/api/rawg', { name }),
  ai: (task, facts) => call(`/api/ai/${task}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(facts) }),
};

// find_app: a game name or App ID becomes [appid, name]
export async function findApp(query) {
  query = String(query).trim();
  if (/^\d+$/.test(query)) return [Number(query), null];
  const items = await api.search(query);
  if (!items.length) throw new Error(`No Steam game found for "${query}".`);
  const exact = items.filter((i) => i.name.toLowerCase() === query.toLowerCase());
  const best = (exact.length ? exact : items)[0];
  return [best.id, best.name];
}

// Run several requests at a time without flooding Steam
export async function pool(items, limit, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
