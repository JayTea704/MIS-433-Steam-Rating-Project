// Feature 1: Rating Estimator (notebook Section 5.1)
import { getMeta, getModel, getRated, getLookup } from '../data.js';
import { makeFeatures, vectorize, predictHGB, explainPrediction, similarGames, steamLabel } from '../model.js';
import { buildGameRow, buildConceptRow } from '../steam.js';
import { api } from '../api.js';
import { esc, $, isNum, metaBand, steamBand, pyRound, tile, grid, aiCard, factsCard, card, hbar, table, pills, status, errorBox, aiUnavailable } from '../ui.js';

const COMMON_CATEGORIES = ['Single-player', 'Multi-player', 'Online Co-op', 'Online PvP', 'Shared/Split Screen',
  'Steam Achievements', 'Full controller support', 'Steam Cloud', 'Steam Workshop', 'Steam Trading Cards', 'In-App Purchases', 'VR Supported'];
const out = $('#results');
const clip = (v) => Math.min(100, Math.max(0, v));
const r0 = (v) => String(pyRound(v, 0));

async function estimate(source) {
  const [meta, A, B, S, rated, lookup] = await Promise.all([getMeta(), getModel('A'), getModel('B'), getModel('steam'), getRated(), getLookup()]);
  const step = (m) => { out.innerHTML = status(m); };
  const [row, info] = source.game ? await buildGameRow(source.game, meta, lookup, step) : buildConceptRow(source.concept, meta);
  step('Running the models...');
  const hasReviews = isNum(row.pct_pos_total) && row.num_reviews_total > 0;
  const key = hasReviews ? 'B' : 'A';
  const model = key === 'B' ? B : A;
  const xMeta = vectorize(makeFeatures(row, meta, hasReviews), model.columns);
  const metaPred = clip(predictHGB(model, xMeta));
  const steamPred = clip(predictHGB(S, vectorize(makeFeatures(row, meta, false), S.columns)));
  const drivers = explainPrediction(model, xMeta, key === 'B' ? meta.MEDIANS_B : meta.MEDIANS_A);
  const peers = similarGames(rated, row.genres, row.tags, info.appid);
  const preds = { meta: pyRound(metaPred, 1), meta_mae: pyRound(meta.MAE_META[key], 1), steam: pyRound(steamPred, 1),
                  model_label: key === 'B' ? 'Model B (store page + player reception)' : 'Model A (store page only)' };
  out.innerHTML = render(info, row, preds, drivers, peers, meta, null, true);

  // OpenAI outlook (write_outlook)
  const facts = {
    game: info.name, status: info.appid === null ? 'concept (not released)' : 'released on Steam',
    description: (info.description || '').slice(0, 400), predicted_metacritic: preds.meta, metacritic_typical_error: preds.meta_mae,
    actual_metacritic: info.actual_meta, predicted_steam_pct_positive: preds.steam, steam_typical_error: pyRound(meta.STEAM_MAE, 1),
    actual_steam_pct_positive: (info.summary || {}).pct_positive ?? null, model_used: preds.model_label,
    model_caveat: 'Release year raises estimates for recent games partly because critics now review fewer, higher-profile games. Mention this if release year is a top factor.',
    factors_raising_or_lowering_metacritic_estimate: Object.fromEntries(drivers.map(([k, v]) => [k, pyRound(v, 1)])),
    comparable_games: peers.map((p) => ({ name: p.name, release_year: p.release_year, metacritic_score: p.metacritic_score, steam_pct_positive: p.pct_pos_total })),
  };
  let ai = null, err = null;
  try { ai = await api.ai('outlook', facts); } catch (e) { err = e.message; }
  out.innerHTML = render(info, row, preds, drivers, peers, meta, ai, false, err);
}

function render(info, row, preds, drivers, peers, meta, ai, aiPending, aiErr) {
  const summary = info.summary || {};
  const actualMeta = info.actual_meta, actualSteam = summary.pct_positive ?? null;
  const steamMae = meta.STEAM_MAE;
  const kicker = info.appid ? 'Rating Estimator · Steam game' : 'Rating Estimator · Game concept';
  const sub = [info.developer, info.release, row.is_free ? 'Free to play' : `$${info.price.toFixed(2)}`].filter(Boolean).join(' · ')
    + (info.appid ? ` · App ID <span class="mono">${info.appid}</span>` : '');
  const labels = [...new Set([...row.genres, ...row.tags.slice(0, 8)])].slice(0, 10);
  const img = info.image ? `<img class="header-img" src="${esc(info.image)}" alt="" onerror="this.remove()">` : '';
  const tiles = [
    tile('Estimated Metacritic', r0(preds.meta), metaBand(preds.meta), `Likely range ${r0(preds.meta - preds.meta_mae)} to ${r0(preds.meta + preds.meta_mae)}`),
    actualMeta ? tile('Actual Metacritic', String(actualMeta), metaBand(actualMeta), `${(actualMeta - preds.meta >= 0 ? '+' : '')}${r0(actualMeta - preds.meta)} vs. estimate`)
               : tile('Actual Metacritic', '–', '', 'No Metacritic score exists yet'),
    tile('Estimated Steam rating', `${r0(preds.steam)}%`, steamBand(preds.steam), `${steamLabel(preds.steam)} · range ${r0(Math.max(preds.steam - steamMae, 0))}% to ${r0(Math.min(preds.steam + steamMae, 100))}%`),
    actualSteam !== null ? tile('Actual Steam rating', `${r0(actualSteam)}%`, steamBand(actualSteam), `${esc(summary.review_score_desc)} · ${summary.total_reviews.toLocaleString('en-US')} reviews`)
                         : tile('Actual Steam rating', '–', '', 'No Steam reviews yet'),
  ];
  const head = card(`<div class="game-head">${img}<div><span class="kicker">${kicker}</span><h2>${esc(info.name)}</h2><span class="small">${sub}</span>${pills(labels)}</div></div>
    ${grid(tiles, 240, 12)}<span class="small">${esc(preds.model_label)} · typical error ±${preds.meta_mae} points Metacritic, ±${r0(steamMae)} points Steam${info.tags_source === 'dataset' ? ' · tags from the dataset' : ''}</span>`);

  let aiHtml;
  if (aiPending) aiHtml = aiCard(status('Asking OpenAI for an outlook...'), 'OpenAI');
  else if (ai) aiHtml = aiCard(`<h3>${esc(ai.result.headline)}</h3><p class="muted">${esc(ai.result.outlook)}</p><span class="kicker">Suggestions</span><ol class="plain">${ai.result.suggestions.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`, `OpenAI ${ai.model}`);
  else aiHtml = aiCard(aiUnavailable(aiErr), 'OpenAI');

  const maxAbs = Math.max(...drivers.map(([, v]) => Math.abs(v)), 1);
  const driverRows = [...drivers].sort((a, b) => b[1] - a[1]).map(([k, v]) =>
    `<div class="bar" style="--lw:190px"><span class="lab">${esc(k)}</span><div class="track" style="position:relative"><div style="position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--muted)"></div><div class="fill ${v < 0 ? 'cmp' : ''}" style="position:absolute;top:0;bottom:0;border-radius:0;${v >= 0 ? 'left:50%' : `left:${50 - (50 * Math.min(Math.abs(v) / maxAbs, 1)).toFixed(1)}%`};width:${(50 * Math.min(Math.abs(v) / maxAbs, 1)).toFixed(1)}%"></div></div><span class="val">${v >= 0 ? '+' : ''}${v.toFixed(1)} pts</span></div>`).join('')
    || '<p class="small">No single factor moved the estimate by more than 0.1 points.</p>';
  const peerRows = peers.map((p) => [esc(p.name), p.release_year ?? '', isNum(p.metacritic_score) ? `<b class="${metaBand(p.metacritic_score)}">${r0(p.metacritic_score)}</b>` : '',
    isNum(p.pct_pos_total) ? `<span class="${steamBand(p.pct_pos_total)}">${r0(p.pct_pos_total)}%</span>` : '', `${r0(p.similarity * 100)}%`]);
  const factsSrc = info.appid ? 'Steam Store API · review API · SteamSpy · Kaggle dataset' : 'Your inputs · Kaggle dataset';
  return `${head}${aiHtml}${grid([
    factsCard(`<h3>What moved the Metacritic estimate</h3><span class="small">Points each factor adds (blue) or removes (gray) compared with a typical game.</span><div class="stack-8">${driverRows}</div>`, 'model'),
    factsCard(`<h3>Most similar games in the dataset</h3>${table(['Game', 'Year', 'Metacritic', 'Steam', 'Similarity'], peerRows, [2, 3, 4])}`, factsSrc),
  ], 560)}<p class="small">Estimates are statistical and should be read as ranges. Generated ${new Date().toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' })}.</p>`;
}

// ---------------------------------------------------------------- form
async function init() {
  const meta = await getMeta().catch(() => null);
  if (meta) {
    $('#c-genres').innerHTML = meta.GENRE_OPTIONS.map((g) => `<label class="check"><input type="checkbox" value="${esc(g)}"${g === 'Indie' ? ' checked' : ''}>${esc(g)}</label>`).join('');
  }
  $('#c-cats').innerHTML = COMMON_CATEGORIES.map((c) => `<label class="check"><input type="checkbox" value="${esc(c)}"${['Single-player', 'Steam Achievements'].includes(c) ? ' checked' : ''}>${esc(c)}</label>`).join('');
  for (const id of ['c-price', 'c-lang', 'c-ach']) {
    const input = $(`#${id}`), o = $(`#${id}-out`);
    const show = () => { o.value = id === 'c-price' ? (Number(input.value) === 0 ? 'Free' : `$${Number(input.value).toFixed(2)}`) : input.value; };
    input.addEventListener('input', show); show();
  }
  const modeBtns = document.querySelectorAll('.seg button');
  modeBtns.forEach((b) => b.addEventListener('click', () => {
    modeBtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('#game-form').hidden = b.dataset.mode !== 'game'; $('#concept-form').hidden = b.dataset.mode !== 'concept';
  }));
  const run = async (btn, source) => {
    btn.disabled = true;
    out.innerHTML = status('Loading the models and dataset...');
    try { await estimate(source); } catch (e) { out.innerHTML = errorBox(`Could not estimate ratings: ${e.message}`); }
    btn.disabled = false;
  };
  $('#game-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#game').value.trim();
    if (!q) { out.innerHTML = errorBox('Enter a Steam game name or App ID.'); return; }
    run(e.submitter || $('#game-form button'), { game: q });
  });
  $('#concept-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const checked = (sel) => [...document.querySelectorAll(`${sel} input:checked`)].map((i) => i.value);
    run(e.submitter || $('#concept-form button'), { concept: {
      name: $('#c-name').value.trim() || 'My Game', genres: checked('#c-genres'), tags: $('#c-tags').value,
      price: Number($('#c-price').value), num_languages: Number($('#c-lang').value), achievements: Number($('#c-ach').value),
      categories: checked('#c-cats'), platforms: checked('#c-plat'), description: $('#c-desc').value } });
  });
  const q = new URLSearchParams(location.search).get('game');
  if (q) { $('#game').value = q; $('#game-form').requestSubmit(); }
}
init();
