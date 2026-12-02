// Feature 2: Game Recommender (notebook Section 6.1)
import { getMeta, getPool } from '../data.js';
import { api, pool as limit } from '../api.js';
import { Tfidf, preparePool, keywordProfile, findCandidates, resolve, MODE_CATEGORIES } from '../recommender.js';
import { steamLabel } from '../model.js';
import { esc, $, isNum, metaBand, steamBand, pyRound, grid, card, aiCard, factsCard, status, errorBox, aiUnavailable, pills, pill } from '../ui.js';

const out = $('#results');
let prepared = null;
async function loadPool(step) {
  if (prepared) return prepared;
  const meta = await getMeta();
  const { games, tfidf } = await getPool((i, n) => step(`Loading the search index (${i} of ${n})...`));
  step('Building the search index for about 37,800 games...');
  await new Promise((r) => setTimeout(r, 30));
  const tf = new Tfidf(tfidf);
  prepared = { meta, tf, games: preparePool(games, tf, meta.PRIOR_MEAN) };
  return prepared;
}

async function interpret(description, meta) {
  if (!description.trim()) return keywordProfile('', meta.TAG_VOCAB);
  try {
    const { result, model } = await api.ai('profile', { description, steam_tag_list: meta.TAG_VOCAB });
    const lookup = new Map(meta.TAG_VOCAB.map((t) => [t.toLowerCase(), t]));
    for (const k of ['desired_tags', 'avoid_tags']) result[k] = result[k].filter((t) => lookup.has(t.toLowerCase())).map((t) => lookup.get(t.toLowerCase()));
    return { ...result, source: 'OpenAI', model };
  } catch (e) {
    return { ...keywordProfile(description, meta.TAG_VOCAB), ai_error: e.message };
  }
}

async function enrich(c, maxPrice) {
  const g = c.game;
  let d;
  try { d = await api.app(g.appid); } catch { return null; }   // delisted or unavailable
  const priceInfo = d.price_overview || {};
  const price = d.is_free ? 0 : (priceInfo.final || 0) / 100;
  if (maxPrice !== null && price > maxPrice) return null;
  const [summary, rawg] = await Promise.all([api.summary(g.appid), api.rawg(d.name || g.name).catch(() => ({}))]);
  let playtime = null, ptSource = null;
  if (rawg.playtime_hours) { playtime = rawg.playtime_hours; ptSource = 'RAWG average'; }
  else {
    const spy = (await api.steamspy(g.appid).catch(() => ({}))).median_forever;
    if (spy) { playtime = spy / 60; ptSource = 'SteamSpy median'; }
    else if (isNum(g.playtime_hours)) { playtime = g.playtime_hours; ptSource = 'dataset median'; }
  }
  const cats = new Set((d.categories || []).map((x) => x.description));
  const plat = d.platforms || {};
  return { ...c, appid: g.appid, tags: g.tags, name: d.name || g.name, image: d.header_image, live_price: price,
    discount: priceInfo.discount_percent || 0, live_rating: summary.pct_positive, live_reviews: summary.total_reviews,
    rating_desc: summary.review_score_desc, release: (d.release_date || {}).date || '',
    developers: (d.developers || []).slice(0, 2).join(', '), publishers: (d.publishers || []).slice(0, 2).join(', '),
    platforms: ['windows', 'mac', 'linux'].filter((p) => plat[p]).map((p) => p[0].toUpperCase() + p.slice(1)).join(', '),
    store_genres: (d.genres || []).map((x) => x.description), store_description: d.short_description || g.short_description,
    modes: Object.entries(MODE_CATEGORIES).filter(([, s]) => [...s].some((x) => cats.has(x))).map(([m]) => m),
    est_playtime: playtime, playtime_source: ptSource,
    metacritic: (d.metacritic || {}).score || (isNum(g.metacritic_score) ? g.metacritic_score : null) };
}

async function recommend(prefs, nResults) {
  const step = (m) => { out.innerHTML = status(m); };
  const { meta, tf, games } = await loadPool(step);
  step('Reading your request...');
  const profile = await interpret(prefs.description, meta);
  step('Searching about 37,800 rated games...');
  const cands = findCandidates(games, tf, prefs, profile, Math.max(12, nResults * 2));
  if (!cands.length) { out.innerHTML = card('<h3>No matches</h3><p class="muted">No games meet every filter. Try raising the maximum price, lowering the minimum rating or setting more preferences to Any.</p>'); return; }
  step(`Checking live Steam data for ${cands.length} candidates...`);
  const live = (await limit(cands, 4, (c) => enrich(c, prefs.max_price))).filter(Boolean);
  let evals = {}, aiErr = null, aiModel = null;
  if (live.length) {
    step('Asking OpenAI how well each game fits...');
    const facts = live.map((g) => ({ appid: g.appid, name: g.name, genres: g.store_genres, tags: g.tags.slice(0, 12),
      description: [...(g.store_description || '')].slice(0, 350).join(''), price_usd: g.live_price, steam_rating_pct: g.live_rating,
      reviews: g.live_reviews, release: g.release, modes: g.modes, playtime_hours: isNum(g.est_playtime) ? pyRound(g.est_playtime, 1) : null }));
    const player = { description: prefs.description, profile_summary: profile.summary, key_traits: profile.key_traits,
      stated_preferences: Object.fromEntries(Object.entries(prefs).filter(([k, v]) => k !== 'description' && ![null, 'Any', 0].includes(v) && !(Array.isArray(v) && !v.length))) };
    try { const r = await api.ai('fit', { player, games: facts }); aiModel = r.model; for (const e of r.result.evaluations) evals[e.appid] = e; }
    catch (e) { aiErr = e.message; }
  }
  for (const g of live) {
    g.ai_fit = evals[g.appid] ? evals[g.appid].fit_score : null;
    g.confidence = pyRound(g.ai_fit !== null ? 0.6 * g.ai_fit + 0.4 * g.match_score : g.match_score, 0);
  }
  const top = live.sort((a, b) => b.confidence - a.confidence).slice(0, nResults);
  out.innerHTML = render(prefs, profile, top, evals, aiErr, aiModel);
}

function render(prefs, profile, top, evals, aiErr, aiModel) {
  const [difficulty, dSrc] = resolve(prefs.difficulty, profile.inferred_difficulty);
  const [mode, mSrc] = resolve(prefs.mode, profile.inferred_mode);
  const prefTile = (label, value, src) => `<div class="tile" style="gap:2px;padding:8px 12px"><span class="small">${label}</span><span style="font-size:14px;font-weight:600">${esc(value || 'Any')}</span><span class="small" style="font-size:11px;font-weight:600;color:${src === 'you' ? 'var(--muted)' : 'var(--accent)'}">${src === 'you' ? 'You' : 'AI-inferred'}${src !== 'you' && value && value !== 'Any' ? ' (ranking only)' : ''}</span></div>`;
  const chips = (items) => (items.length ? pills(items, 'ink') : '<span class="small">None</span>');
  const profileInner = `<h3>How we read your request</h3><p class="muted">${esc(profile.summary)}</p>
    <div class="stack-8"><span class="small">Key traits</span>${chips(profile.key_traits)}</div>
    <div class="stack-8"><span class="small">Looking for tags</span>${chips(profile.desired_tags)}</div>
    <div class="stack-8"><span class="small">Avoiding tags</span>${chips(profile.avoid_tags)}</div>
    ${grid([prefTile('Genres', prefs.genres.join(', '), 'you'), prefTile('Max price', prefs.max_price !== null ? `$${prefs.max_price.toFixed(2)}` : null, 'you'),
            prefTile('Playtime', prefs.playtime, 'you'), prefTile('Game mode', mode, mSrc), prefTile('Difficulty', difficulty, dSrc),
            prefTile('Min rating', prefs.min_rating ? `${prefs.min_rating}% positive` : null, 'you')], 130, 8)}`;
  const profileBox = profile.source === 'OpenAI' ? aiCard(profileInner, `OpenAI ${profile.model}`)
    : factsCard(profileInner + (profile.ai_error ? `<p class="small">AI reading unavailable (${esc(profile.ai_error)}), so keyword matching was used.</p>` : ''), 'keyword matching');

  const cards = top.map((g, i) => {
    const ev = evals[g.appid];
    const price = g.live_price === 0 ? 'Free' : `$${g.live_price.toFixed(2)}${g.discount ? ` (${g.discount}% off)` : ''}`;
    const rating = g.live_rating !== null ? `<span class="${steamBand(g.live_rating)}" style="font-weight:600">${pyRound(g.live_rating, 0)}% positive</span> <span class="muted">of ${g.live_reviews.toLocaleString('en-US')} · ${esc(g.rating_desc || steamLabel(g.live_rating, g.live_reviews))}</span>` : 'No reviews';
    const meta = isNum(g.metacritic) ? ` · Metacritic <b class="${metaBand(g.metacritic)}">${pyRound(g.metacritic, 0)}</b>` : '';
    const playtime = isNum(g.est_playtime) && g.est_playtime > 0 ? `${pyRound(g.est_playtime, 0)} hours <span class="small">(${esc(g.playtime_source)})</span>` : '<span class="muted">Unknown</span>';
    const labels = [...new Set([...g.store_genres, ...g.tags.slice(0, 6)])].slice(0, 9);
    const facts = factsCard(`<div class="kv"><span>Price</span><span>${price}</span><span>Rating</span><span>${rating}${meta}</span>
      <span>Released</span><span>${esc(g.release)}</span><span>Developer</span><span>${esc(g.developers)}${g.publishers && g.publishers !== g.developers ? ` · Publisher: ${esc(g.publishers)}` : ''}</span>
      <span>Platforms</span><span>${esc(g.platforms)}</span><span>Modes</span><span>${esc(g.modes.join(', ') || 'Not listed')}</span><span>Playtime</span><span>${playtime}</span></div>
      ${pills(labels)}<p class="small">${esc(g.store_description)}</p>`, `Steam API${g.playtime_source === 'RAWG average' ? ' · RAWG' : ''} · Kaggle dataset`);
    const analysis = ev ? aiCard(`<p><b>Fit score ${ev.fit_score}/100</b> <span class="muted">· Best for: ${esc(ev.best_for)}</span></p><p class="muted"><b style="color:var(--ink)">Why it fits.</b> ${esc(ev.why_it_fits)}</p><p class="muted"><b style="color:var(--ink)">Watch out.</b> ${esc(ev.watch_out)}</p>`, `OpenAI ${aiModel}`)
      : aiCard(aiUnavailable(aiErr || 'OpenAI did not return an evaluation for this game'), 'OpenAI');
    const img = g.image ? `<img class="header-img" style="width:184px" src="${esc(g.image)}" alt="" onerror="this.remove()">` : '';
    return card(`<div class="game-head" style="align-items:flex-start">${img}<div><span class="kicker">Recommendation ${i + 1}</span><h2><a href="https://store.steampowered.com/app/${g.appid}/" style="color:var(--ink);text-decoration:none">${esc(g.name)}</a></h2></div>
      <div class="tile" style="flex:0 0 auto;align-items:flex-end;padding:12px 16px"><span class="small">Confidence</span><span class="num accent">${g.confidence}</span><span class="small">Match ${pyRound(g.match_score, 0)}${ev ? ` · AI fit ${ev.fit_score}` : ''}</span></div></div>
      ${grid([facts, analysis], 280, 12)}`);
  }).join('');
  return `${profileBox}<p class="small">Confidence = 60% AI fit score + 40% data match score (content similarity, tag overlap, review quality, soft preferences and popularity). Without an AI evaluation, confidence equals the match score.</p>${cards}`;
}

// ---------------------------------------------------------------- form
(async () => {
  const meta = await getMeta().catch(() => null);
  if (meta) $('#r-genres').innerHTML = meta.GENRE_OPTIONS.map((g) => `<label class="check"><input type="checkbox" value="${esc(g)}">${esc(g)}</label>`).join('');
})();
for (const [id, fmt] of [['r-price', (v) => (Number(v) === 0 ? 'Any' : `$${v}`)], ['r-rating', (v) => (Number(v) === 0 ? 'Any' : `${v}%`)], ['r-n', (v) => v]]) {
  const i = $(`#${id}`), o = $(`#${id}-out`); const show = () => { o.value = fmt(i.value); }; i.addEventListener('input', show); show();
}
$('#rec-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#rec-form button'); btn.disabled = true;
  const prefs = { description: $('#r-desc').value.trim(), genres: [...document.querySelectorAll('#r-genres input:checked')].map((i) => i.value),
    max_price: Number($('#r-price').value) || null, playtime: $('#r-play').value, mode: $('#r-mode').value,
    difficulty: $('#r-diff').value, min_rating: Number($('#r-rating').value) };
  try { await recommend(prefs, Number($('#r-n').value)); } catch (err) { out.innerHTML = errorBox(`Could not generate recommendations: ${err.message}`); }
  btn.disabled = false;
});
