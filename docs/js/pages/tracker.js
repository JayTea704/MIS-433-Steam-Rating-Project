// Feature 3 with Bonus Feature 4: Live Popularity Tracker and Then vs. Now (notebook Section 6.2)
import { getLookup } from '../data.js';
import { api, findApp, pool as limit } from '../api.js';
import { esc, $, isNum, fmtPlayers, tile, grid, aiCard, factsCard, hbar, table, status, errorBox, aiUnavailable, lineChart, pyRound } from '../ui.js';

const out = $('#results');
let mode = 'top', watching = null;

async function describe(appid, lookup) {
  const k = lookup.get(appid);
  if (k) return { name: k.name, genres: k.genres, peak_march_2025: k.peak_ccu, release_year: k.release_year };
  try {
    const d = await api.app(appid);
    const y = ((d.release_date || {}).date || '').match(/(\d{4})/);
    return { name: d.name || `App ${appid}`, genres: (d.genres || []).map((g) => g.description), peak_march_2025: NaN, release_year: y ? Number(y[1]) : NaN };
  } catch { return { name: `App ${appid}`, genres: [], peak_march_2025: NaN, release_year: NaN }; }
}
async function addContext(rows, lookup) {
  await limit(rows, 4, async (r) => Object.assign(r, await describe(r.appid, lookup)));
  for (const r of rows) {
    const base = r.peak_march_2025 > 0 ? r.peak_march_2025 : NaN;
    const now = 'peak_today' in r ? r.peak_today : r.current_players;
    r.change_vs_2025 = isNum(base) && isNum(now) ? (now / base - 1) * 100 : NaN;
  }
  return rows;
}
async function topGames(n, lookup) {
  const chart = await api.charts();
  const ranks = (chart.ranks || []).slice(0, n);
  const rows = await limit(ranks, 6, async (r) => ({ rank: r.rank, appid: r.appid, last_week_rank: r.last_week_rank,
    peak_today: r.peak_in_game, current_players: await api.players(r.appid).catch(() => null) ?? NaN }));
  await addContext(rows, lookup);
  for (const r of rows) r.rank_change = r.last_week_rank > 0 ? r.last_week_rank - r.rank : NaN;
  return [rows, chart.rollup_date];
}
async function specificGames(names, lookup) {
  const rows = [], skipped = [];
  for (const g of names) {
    try { const [appid] = await findApp(g); rows.push({ appid, current_players: await api.players(appid).catch(() => null) ?? NaN }); }
    catch { skipped.push(g); }
  }
  return [rows.length ? await addContext(rows, lookup) : [], skipped];
}

async function track(names, n) {
  const lookup = await getLookup();
  out.innerHTML = status('Loading live Steam data...');
  let data, chartDate = null, skipped = [];
  if (names.length) { [data, skipped] = await specificGames(names, lookup); if (!data.length) throw new Error('None of those games were found on Steam.'); }
  else [data, chartDate] = await topGames(n, lookup);
  const m = names.length ? 'specific' : 'top';
  stamp();
  out.innerHTML = render(data, null, true, null, chartDate, m, skipped);
  const cols = ['rank', 'name', 'genres', 'release_year', 'current_players', 'peak_today', 'rank_change', 'peak_march_2025', 'change_vs_2025'];
  const records = data.map((r) => Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, typeof r[c] === 'number' ? (isNum(r[c]) ? pyRound(r[c], 1) : null) : r[c]])));
  let ai = null, err = null;
  try { ai = await api.ai('pulse', records); } catch (e) { err = e.message; }
  out.innerHTML = render(data, ai, false, err, chartDate, m, skipped);
}

function render(data, ai, pending, err, chartDate, m, skipped) {
  const total = data.reduce((s, r) => s + (isNum(r.current_players) ? r.current_players : 0), 0);
  const valueCol = m === 'top' ? 'peak_today' : 'current_players';
  const sorted = [...data].sort((a, b) => (b[valueCol] || 0) - (a[valueCol] || 0));
  const maxV = Math.max(...sorted.map((r) => r[valueCol] || 0), 1);
  const leader = sorted[0];
  const movers = data.filter((r) => isNum(r.rank_change)).sort((a, b) => b.rank_change - a.rank_change);
  const tiles = [tile('Players right now', fmtPlayers(total), '', `Across these ${data.length} games`),
    tile(m === 'top' ? 'Top game today' : 'Most players now', fmtPlayers(leader[valueCol]), 'accent', `${esc(leader.name)}${m === 'top' ? ' peak' : ''}`)];
  if (m === 'top') tiles.push(movers.length && movers[0].rank_change > 0 ? tile('Biggest riser', `▲ ${movers[0].rank_change}`, '', esc(movers[0].name)) : tile('Biggest riser', '–', '', 'No games moved up this week'));
  let aiHtml;
  if (pending) aiHtml = aiCard(status('Asking OpenAI for a market pulse...'), 'OpenAI');
  else if (ai) { const p = ai.result; aiHtml = aiCard(`<h3>${esc(p.headline)}</h3><ul style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px" class="muted">${p.insights.map((i) => `<li>${esc(i)}</li>`).join('')}</ul><p class="muted"><b style="color:var(--ink)">Movers.</b> ${esc(p.movers)}</p><div class="callout"><span class="kicker ai">Developer takeaway</span><p>${esc(p.takeaway)}</p></div>`, `OpenAI ${ai.model} · market pulse`); }
  else aiHtml = aiCard(aiUnavailable(err), 'OpenAI');

  const bars = sorted.map((r, i) => hbar(r.name, fmtPlayers(r[valueCol]), (r[valueCol] || 0) / maxV * 100, i !== 0)).join('');
  const ch = data.filter((r) => isNum(r.change_vs_2025)).sort((a, b) => b.change_vs_2025 - a.change_vs_2025);
  const maxC = Math.max(...ch.map((r) => Math.min(Math.abs(r.change_vs_2025), 300)), 1);
  const changeBars = ch.length ? ch.map((r) => hbar(r.name, `${r.change_vs_2025 >= 0 ? '+' : ''}${pyRound(r.change_vs_2025, 0)}%`, Math.min(Math.abs(r.change_vs_2025), 300) / maxC * 100, r.change_vs_2025 < 0)).join('')
    : '<p class="small">No March 2025 data for these games.</p>';
  const move = (r) => (!isNum(r.rank_change) ? '<span class="muted">New</span>' : r.rank_change > 0 ? `▲ ${r.rank_change}` : r.rank_change < 0 ? `▼ ${-r.rank_change}` : '<span class="muted">–</span>');
  const change = (v) => (isNum(v) ? `<b>${v >= 0 ? '+' : ''}${pyRound(v, 0)}%</b>` : '<span class="muted">New since dataset</span>');
  const headers = [...(m === 'top' ? ['Rank', 'Move'] : []), 'Game', 'Genres', 'Players now', ...(m === 'top' ? ['Peak today'] : []), 'Peak, Mar 2025', m === 'top' ? 'Peak today vs. Mar 2025' : 'Now vs. Mar 2025 peak'];
  const rows = data.map((r) => [...(m === 'top' ? [`<b>${r.rank}</b>`, move(r)] : []), `<b>${esc(r.name)}</b>`, `<span class="muted">${esc(r.genres.slice(0, 3).join(', '))}</span>`,
    fmtPlayers(r.current_players), ...(m === 'top' ? [fmtPlayers(r.peak_today)] : []), fmtPlayers(r.peak_march_2025) || '–', change(r.change_vs_2025)]);
  const numCols = m === 'top' ? [4, 5, 6, 7] : [2, 3, 4];
  const chartNote = chartDate ? ` · chart date ${new Date(chartDate * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}` : '';
  return `${grid(tiles, 200, 12)}${skipped.length ? `<p class="small">Skipped (not found on Steam): ${esc(skipped.join(', '))}</p>` : ''}${aiHtml}
    ${grid([factsCard(`<h3>${m === 'top' ? 'Peak players today' : 'Players in game right now'}</h3><div class="stack-8">${bars}</div>`, m === 'top' ? 'Steam Charts API' : 'Steam player count API'),
            factsCard(`<h3>Then vs. now: ${m === 'top' ? "today's peak" : 'current players'} vs. March 2025 peak</h3><div class="stack-8">${changeBars}</div><span class="small">Bars capped at +300%.</span>`, 'Kaggle dataset · Steam player count API')], 340)}
    ${factsCard(`<h3>Live numbers</h3>${table(headers, rows, numCols)}<span class="small">"Peak, Mar 2025" is the peak concurrent player count in the Kaggle dataset snapshot. Peaks vary by day of the week and time of day, so the comparison shows direction, not precise growth${chartNote}.</span>`, 'Steam Charts API · Steam player count API · Kaggle dataset (March 2025)')}`;
}

// watch_live: poll current players every 30 seconds and redraw a line chart
async function watch(names, minutes) {
  const lookup = await getLookup();
  out.innerHTML = status('Looking up games...');
  const ids = [];
  for (const g of names) { try { const [appid] = await findApp(g); ids.push({ appid, name: (await describe(appid, lookup)).name }); } catch { /* skip */ } }
  if (!ids.length) throw new Error('None of those games were found on Steam.');
  const series = ids.map((x) => ({ name: x.name, points: [] }));
  const steps = Math.max(1, Math.floor(minutes * 60 / 30));
  let step = 0;
  const token = {}; watching = token; $('#p-stop').hidden = false;
  const tick = async () => {
    if (watching !== token) return;
    const t = Date.now();
    const counts = await Promise.all(ids.map((x) => api.players(x.appid).catch(() => null)));
    counts.forEach((c, i) => series[i].points.push({ t, v: c ?? NaN }));
    stamp();
    out.innerHTML = factsCard(`<h3>Live player counts</h3><span class="small">Reading ${step + 1} of ${steps + 1} · updated ${new Date(t).toLocaleTimeString()}</span>${lineChart(series)}`, 'Steam player count API');
    if (step++ < steps && watching === token) setTimeout(tick, 30000); else stop();
  };
  await tick();
}
function stop() { watching = null; $('#p-stop').hidden = true; $('#trk-form button[type=submit]').disabled = false; }
const stamp = () => { $('#p-stamp').textContent = `Last updated ${new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`; };

// ---------------------------------------------------------------- form
for (const id of ['p-top', 'p-minutes']) { const i = $(`#${id}`), o = $(`#${id}-out`); const s = () => { o.value = i.value; }; i.addEventListener('input', s); s(); }
document.querySelectorAll('.seg button').forEach((b, _, all) => b.addEventListener('click', () => {
  all.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  mode = b.dataset.mode; $('#top-fields').hidden = mode !== 'top'; $('#specific-fields').hidden = mode !== 'specific';
}));
$('#p-stop').addEventListener('click', stop);
$('#trk-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#trk-form button[type=submit]'); btn.disabled = true; watching = null;
  const names = mode === 'specific' ? $('#p-games').value.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (mode === 'specific' && !names.length) { out.innerHTML = errorBox('List at least one game, separated by commas.'); btn.disabled = false; return; }
  try {
    if (mode === 'specific' && $('#p-live').checked) { await watch(names, Number($('#p-minutes').value)); return; }
    await track(names, Number($('#p-top').value));
  } catch (err) { out.innerHTML = errorBox(`Could not load popularity data: ${err.message}`); }
  btn.disabled = false;
});
$('#trk-form').requestSubmit();
