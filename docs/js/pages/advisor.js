// Feature 5: Review Improvement Advisor (notebook Section 5.2)
import { getMeta, getLookup } from '../data.js';
import { api, findApp } from '../api.js';
import { collectReviews, analyzeReviews, benchmarkRating, monthlyHistory } from '../reviews.js';
import { steamLabel } from '../model.js';
import { esc, $, steamBand, pyRound, tile, grid, card, aiCard, factsCard, hbar, table, status, errorBox, aiUnavailable, pills } from '../ui.js';

const out = $('#results');
const ORDER = { High: 0, Medium: 1, Low: 2 };

async function advise(game, nReviews, dayRange) {
  const step = (m) => { out.innerHTML = status(m); };
  step('Finding the game on Steam...');
  const [meta, lookup] = await Promise.all([getMeta(), getLookup()]);
  const tfidf = await fetch(new URL('../../data/tfidf.json', import.meta.url)).then((r) => r.json());
  const [appid] = await findApp(game);
  const [d, summary] = await Promise.all([api.app(appid), api.summary(appid)]);
  const name = d.name, genres = (d.genres || []).map((g) => g.description);
  if (summary.total_reviews < 20) throw new Error(`${name} has only ${summary.total_reviews} reviews, too few to analyze.`);
  step(`Downloading up to ${nReviews} reviews of ${name}...`);
  const reviews = await collectReviews(appid, Math.floor(nReviews * 0.6), Math.floor(nReviews * 0.4), dayRange);
  step('Analyzing themes and distinctive terms...');
  const { themes, terms, stats } = analyzeReviews(reviews, tfidf.stop_words);
  const hist = monthlyHistory(await api.history(appid));
  const bench = benchmarkRating(appid, genres, summary.pct_positive, meta, lookup);
  const view = { d, summary, stats, bench, terms, themes, hist, dayRange };
  out.innerHTML = render(view, null, true);

  const pick = (rs, n) => [...rs].sort((a, b) => b.helpful_score - a.helpful_score).slice(0, n).map((r) => [...r.text].slice(0, 600).join(''));
  const facts = {
    game: name, genres, overall_steam_rating: summary, sample_statistics: stats, genre_benchmark: bench,
    theme_mentions_pct: Object.fromEntries(themes.map((t) => [t.theme, { 'Negative reviews': pyRound(t.negative, 1), 'Positive reviews': pyRound(t.positive, 1) }])),
    terms_most_specific_to_negative_reviews: terms.map((t) => t.term),
    negative_reviews: pick(reviews.filter((r) => !r.voted_up), 45), positive_reviews: pick(reviews.filter((r) => r.voted_up), 20),
  };
  let ai = null, err = null;
  try { ai = await api.ai('advice', facts); } catch (e) { err = e.message; }
  out.innerHTML = render(view, ai, false, err);
}

function render({ d, summary, stats, bench, terms, themes, hist, dayRange }, ai, pending, err) {
  const window = dayRange === 0 ? 'all time' : `last ${dayRange} days`;
  const pct = summary.pct_positive;
  const march = bench.march_2025_pct !== null && bench.march_2025_pct !== undefined
    ? ` · was ${pyRound(bench.march_2025_pct, 0)}% in March 2025 (${pct - bench.march_2025_pct >= 0 ? '+' : ''}${pyRound(pct - bench.march_2025_pct, 0)} pts)` : '';
  const benchTile = bench.percentile !== null
    ? tile('Genre benchmark', `${bench.percentile}%`, '', `Rated higher than ${bench.percentile}% of ${bench.peer_count.toLocaleString('en-US')} ${esc(bench.peer_genre)} games with 500+ reviews (genre median ${pyRound(bench.peer_median, 0)}%)`)
    : tile('Genre benchmark', '–', '', 'No benchmark available');
  const img = d.header_image ? `<img class="header-img" src="${esc(d.header_image)}" alt="" onerror="this.remove()">` : '';
  const head = card(`<div class="game-head">${img}<div><span class="kicker">Review Improvement Advisor</span><h2>${esc(d.name)}</h2>
    <span class="small">${esc((d.developers || []).join(', '))} · ${esc((d.release_date || {}).date || '')} · ${stats.negative_sampled} negative and ${stats.positive_sampled} positive reviews from the ${window}</span></div></div>
    ${grid([
      tile('Steam rating, all reviews', `${pyRound(pct, 0)}%`, steamBand(pct), `${esc(summary.review_score_desc || steamLabel(pct, summary.total_reviews))} · ${summary.total_reviews.toLocaleString('en-US')} reviews${march}`),
      benchTile,
      tile('Median hours at review', stats.median_hours_negative ?? '–', '', `Negative reviewers, vs. ${stats.median_hours_positive ?? '–'} for positive · ${stats.pct_negative_under_2h ?? '–'}% of negative reviewers played under 2 hours`),
    ], 200, 12)}`);

  // monthly trend: last 24 full months
  const now = new Date(), thisMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const from = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 24, 1);
  const h = hist.filter((m) => m.month < thisMonth && m.month >= from);
  const maxVol = Math.max(...h.map((m) => m.total), 1);
  const cols = h.map((m) => {
    const label = new Date(m.month).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    const tip = `${new Date(m.month).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}: ${Number.isNaN(m.pct_positive) ? 'no reviews' : `${pyRound(m.pct_positive, 0)}% positive`} of ${m.total.toLocaleString('en-US')} reviews`;
    return `<div class="c" title="${esc(tip)}"><div class="area"><div class="b" style="height:${Number.isNaN(m.pct_positive) ? 0 : (m.pct_positive / 100 * 140).toFixed(0)}px"></div></div>
      <div style="height:28px;width:100%;display:flex;align-items:flex-start;justify-content:center"><div style="width:70%;height:${(m.total / maxVol * 28).toFixed(0)}px;background:var(--compare);border-radius:0 0 4px 4px"></div></div><span>${label}</span></div>`;
  }).join('');
  const trend = h.length ? factsCard(`<h3>Share of positive reviews by month</h3><div class="legend"><span><i style="background:var(--accent)"></i>% positive</span><span><i style="background:var(--compare)"></i>Review volume</span></div><div class="cols">${cols}</div><span class="small">Hover a month for exact numbers. Last ${h.length} full months.</span>`, 'Steam review histogram')
    : factsCard('<h3>Share of positive reviews by month</h3><p class="small">Review history unavailable.</p>', 'Steam review histogram');

  const t = [...themes].sort((a, b) => b.negative - a.negative);
  const themeHtml = t.map((x) => `<div class="stack-8" style="gap:4px"><span class="small" style="color:var(--ink)">${esc(x.theme)}</span>${hbar('Negative', `${pyRound(x.negative, 0)}%`, x.negative, false, 70)}${hbar('Positive', `${pyRound(x.positive, 0)}%`, x.positive, true, 70)}</div>`).join('');
  const termHtml = terms.length ? pills(terms.slice(0, 12).map((x) => x.term)) : '<p class="small">Not enough reviews.</p>';

  let aiHtml;
  if (pending) aiHtml = aiCard(status('Asking OpenAI for strengths, pain points and recommendations (20 to 60 seconds)...'), 'OpenAI');
  else if (!ai) aiHtml = aiCard(aiUnavailable(err), 'OpenAI');
  else {
    const r = ai.result;
    const pains = r.pain_points.map((p) => `<div class="pain"><span class="badge">${esc(p.severity)}</span><div class="stack-8" style="gap:4px;min-width:0"><p><b>${esc(p.title)}</b></p><p class="small">${esc(p.detail)}</p><p class="quote">"${esc(p.evidence_quote)}"</p></div></div>`).join('');
    const recs = [...r.recommendations].sort((a, b) => ORDER[a.impact] - ORDER[b.impact] || -ORDER[a.effort] + ORDER[b.effort]);
    const recRows = recs.map((x, i) => [`<b>${i + 1}</b>`, `<b>${esc(x.action)}</b><br><span class="small">${esc(x.rationale)}</span>`, esc(x.addresses), esc(x.impact), esc(x.effort)]);
    aiHtml = aiCard(`<h3>Player sentiment summary</h3><p class="muted">${esc(r.summary)}</p>
      <span class="kicker">Strengths to protect</span><ul class="plain" style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">${r.strengths.map((s) => `<li><b>${esc(s.title)}.</b> <span class="muted">${esc(s.detail)}</span></li>`).join('')}</ul>
      <div><span class="kicker">Pain points</span><div style="height:8px"></div>${pains}</div>`, `OpenAI ${ai.model}`)
      + aiCard(`<h3>Recommended improvements</h3><span class="small">Sorted so high-impact, lower-effort items come first.</span>${table(['#', 'Action', 'Addresses', 'Impact', 'Effort'], recRows)}
      <div class="callout"><span class="kicker ai">Quick win</span><p>${esc(r.quick_win)}</p></div>`, `OpenAI ${ai.model}`);
  }
  return `${head}${trend}${aiHtml}${grid([
    factsCard(`<h3>Themes in negative vs. positive reviews</h3><div class="stack-12">${themeHtml}</div>`, 'keyword analysis'),
    factsCard(`<h3>Terms most specific to negative reviews</h3>${termHtml}<span class="small">Ranked by smoothed log-odds of appearing in negative vs. positive reviews.</span>`, 'word counts'),
  ], 340)}<p class="small">Data: Steam review API, review histogram and Store API; genre benchmark from the Kaggle Steam Games Dataset 2025. Generated ${new Date().toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' })}.</p>`;
}

const n = $('#adv-n'), nOut = $('#adv-n-out');
const show = () => { nOut.value = n.value; }; n.addEventListener('input', show); show();
$('#adv-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const game = $('#adv-game').value.trim();
  if (!game) { out.innerHTML = errorBox('Enter a Steam game name or App ID.'); return; }
  const btn = $('#adv-form button'); btn.disabled = true;
  try { await advise(game, Number(n.value), Number($('#adv-window').value)); } catch (err) { out.innerHTML = errorBox(`Could not analyze reviews: ${err.message}`); }
  btn.disabled = false;
});
const q = new URLSearchParams(location.search).get('game');
if (q) { $('#adv-game').value = q; $('#adv-form').requestSubmit(); }
