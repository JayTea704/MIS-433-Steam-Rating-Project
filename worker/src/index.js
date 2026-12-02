// Cloudflare Worker for the MIS 433 Steam Game Insights site.
// It proxies the Steam endpoints the browser cannot call directly (CORS) and holds the OpenAI key.
// The OpenAI prompts and JSON schemas live here, copied from the notebook, so the key can only be
// used for the site's five report types.

const UA = 'MIS433-StudentProject/1.0 (educational use)';
const AGE_GATE = 'birthtime=568022401; lastagecheckage=1-0-1988; wants_mature_content=1';

// ---------------------------------------------------------------- helpers
function cors(env, request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes('*') || allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return ok ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' } : null;
}
const json = (data, status, headers) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });

async function steamGet(url, { ttl = 600, text = false, cookie = false } = {}, ctx) {
  const cache = caches.default;
  const key = new Request(url);
  const hit = await cache.match(key);
  if (hit) return text ? hit.text() : hit.json();
  let r;
  for (let attempt = 0; attempt < 3; attempt++) {
    r = await fetch(url, { headers: { 'User-Agent': UA, ...(cookie ? { Cookie: AGE_GATE } : {}) } });
    if (r.status !== 429) break;
    await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
  }
  if (r.status === 429) throw new HttpError(429, 'Steam is rate-limiting requests. Wait a minute and try again.');
  if (!r.ok) throw new HttpError(502, `Steam returned HTTP ${r.status}.`);
  const body = await r.text();
  if (ttl > 0) ctx.waitUntil(cache.put(key, new Response(body, { headers: { 'Cache-Control': `public, max-age=${ttl}` } })));
  return text ? body : JSON.parse(body);
}
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const qs = (o) => new URLSearchParams(o).toString();

// ---------------------------------------------------------------- Steam endpoints (notebook Section 5.0.2)
async function search(term, ctx) {
  const d = await steamGet(`https://store.steampowered.com/api/storesearch/?${qs({ term, l: 'english', cc: 'US' })}`, { ttl: 3600 }, ctx);
  return (d.items || []).filter((i) => i.type === 'app').map((i) => ({ id: i.id, name: i.name }));
}
async function appDetails(appid, ctx) {
  const d = await steamGet(`https://store.steampowered.com/api/appdetails?${qs({ appids: appid, cc: 'us', l: 'english' })}`, { ttl: 3600 }, ctx);
  const e = d[String(appid)] || {};
  if (!e.success) throw new HttpError(404, `Steam returned no store data for App ID ${appid}.`);
  const x = e.data;
  // trim the large HTML fields the site never uses
  delete x.detailed_description; delete x.about_the_game; delete x.pc_requirements; delete x.mac_requirements;
  delete x.linux_requirements; delete x.legal_notice; delete x.package_groups;
  x.screenshots_count = (x.screenshots || []).length; x.movies_count = (x.movies || []).length;
  delete x.screenshots; delete x.movies;
  return x;
}
async function storeTags(appid, ctx) {
  try {
    const html = await steamGet(`https://store.steampowered.com/app/${appid}/?l=english`, { ttl: 3600, text: true, cookie: true }, ctx);
    const m = html.match(/InitAppTagModal\(\s*\d+,\s*(\[.*?\])\s*,/s);
    return m ? JSON.parse(m[1]).map((t) => t.name) : [];
  } catch { return []; }
}
const REVIEWS_URL = 'https://api.steampowered.com/IUserReviewsService/GetAppReviews/v1/';
const reviewsPage = (appid, params, ctx, ttl = 600) =>
  steamGet(`${REVIEWS_URL}?${qs({ input_json: JSON.stringify({ appid: Number(appid), purchase_type: 1, ...params }) })}`, { ttl }, ctx)
    .then((d) => d.response || {});
async function reviewSummary(appid, ctx) {
  const s = (await reviewsPage(appid, { num_per_page: 1, languages: ['all'] }, ctx)).query_summary || {};
  const total = s.total_reviews || 0;
  return { total_reviews: total, total_positive: s.total_positive || 0, total_negative: s.total_negative || 0,
           review_score_desc: s.review_score_desc || 'No reviews',
           pct_positive: total ? Math.round(1000 * (s.total_positive || 0) / total) / 10 : null };
}
async function fetchReviews(appid, { type = 'all', n = 100, sort = 'helpful', day_range = 365, language = 'english' }, ctx) {
  const types = { all: 0, positive: 1, negative: 2 }, filters = { helpful: 0, recent: 1 };
  const out = []; let cursor = '*'; const seen = new Set();
  while (out.length < n) {
    const page = await reviewsPage(appid, { review_type: types[type], filter: filters[sort], day_range: Number(day_range),
      languages: [language], cursor, num_per_page: Math.min(100, n - out.length) }, ctx);
    const batch = page.reviews || [];
    out.push(...batch);
    const next = page.cursor;
    if (!batch.length || !next || next === cursor || seen.has(next)) break;
    seen.add(cursor); cursor = next;
  }
  return out.slice(0, n).map((r) => ({ id: r.recommendationid, voted_up: !!r.voted_up, review: r.review || '',
    votes_up: r.votes_up || 0, weighted_vote_score: Number(r.weighted_vote_score || 0),
    playtime_at_review: (r.author || {}).playtime_at_review || 0, refunded: !!r.refunded,
    early_access: !!r.written_during_early_access, timestamp_created: r.timestamp_created || 0 }));
}
async function reviewHistory(appid, ctx) {
  try {
    const d = await steamGet(`https://store.steampowered.com/appreviewhistogram/${appid}?l=english`, { ttl: 3600 }, ctx);
    return ((d.results || {}).rollups || []).map((r) => ({ date: r.date, up: r.recommendations_up, down: r.recommendations_down }));
  } catch { return []; }
}
async function currentPlayers(appid, ctx) {
  try {
    const d = await steamGet(`https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=${appid}`, { ttl: 30 }, ctx);
    return (d.response || {}).player_count ?? null;
  } catch { return null; }
}
async function steamspy(appid, ctx) {
  try { return await steamGet(`https://steamspy.com/api.php?${qs({ request: 'appdetails', appid })}`, { ttl: 86400 }, ctx); } catch { return {}; }
}
async function mostPlayed(ctx) {
  const d = await steamGet('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/', { ttl: 300 }, ctx);
  return d.response || {};
}
async function rawg(name, env, ctx) {
  if (!env.RAWG_API_KEY) return {};
  try {
    const d = await steamGet(`https://api.rawg.io/api/games?${qs({ key: env.RAWG_API_KEY, search: name, page_size: 1 })}`, { ttl: 86400 }, ctx);
    const g = (d.results || [{}])[0] || {};
    return { rawg_name: g.name, playtime_hours: g.playtime || null, esrb: (g.esrb_rating || {}).name || null };
  } catch { return {}; }
}

// ---------------------------------------------------------------- OpenAI (notebook ask_openai and the five prompts)
const obj = (props) => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false });
const level = { type: 'string', enum: ['High', 'Medium', 'Low'] };
const TASKS = {
  outlook: {
    name: 'rating_outlook',
    schema: obj({ headline: { type: 'string', description: 'A headline of 12 words or fewer' },
                  outlook: { type: 'string', description: 'A paragraph of 80 to 120 words' },
                  suggestions: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 } }),
    system: "You are a games market analyst writing for an indie developer or publisher. You receive model predictions for a game's Metacritic score and Steam rating, the factors that moved the predictions, and comparable games from a dataset of 89,000 Steam games. Use only the facts provided. Present predictions as estimates with their ranges, not certainties. Context: the median Metacritic score is 75 and the median Steam game is 81% positive. For a released game, compare predictions with the actual scores when given. Suggestions must be specific and actionable for the developer.",
  },
  advice: {
    name: 'review_advice',
    schema: obj({
      summary: { type: 'string', description: '2 to 3 sentences on overall player sentiment' },
      strengths: { type: 'array', minItems: 3, maxItems: 3, items: obj({ title: { type: 'string' }, detail: { type: 'string' } }) },
      pain_points: { type: 'array', minItems: 4, maxItems: 5, items: obj({ title: { type: 'string' }, detail: { type: 'string' }, severity: level,
                     evidence_quote: { type: 'string', description: 'Short quote copied from a review' } }) },
      recommendations: { type: 'array', minItems: 5, maxItems: 5, items: obj({ action: { type: 'string' }, rationale: { type: 'string' },
                         addresses: { type: 'string' }, impact: level, effort: level }) },
      quick_win: { type: 'string', description: 'One improvement that is cheap and fast to ship' } }),
    system: 'You are a senior game product analyst. You receive Steam review statistics and a sample of the most helpful positive and negative player reviews for one game. Identify what players value and what drives negative reviews, then recommend concrete improvements the developer could ship. Base every claim on the provided reviews and statistics; theme percentages show how often a theme appears in each review group. Evidence quotes must be copied from the provided reviews (trim them to under 25 words). Recommendations must be specific actions, not general advice, and should be ordered from highest to lowest priority.',
  },
  profile: {
    name: 'preference_profile',
    schema: obj({
      summary: { type: 'string', description: 'One sentence restating what the player wants' },
      key_traits: { type: 'array', items: { type: 'string' }, description: '3 to 6 short gameplay characteristics' },
      desired_tags: { type: 'array', items: { type: 'string' }, description: 'Up to 8 Steam tags from the provided list' },
      avoid_tags: { type: 'array', items: { type: 'string' }, description: 'Up to 5 Steam tags from the list the player would dislike' },
      inferred_genres: { type: 'array', items: { type: 'string' } },
      inferred_difficulty: { type: 'string', enum: ['Any', 'Relaxed', 'Moderate', 'Challenging'] },
      inferred_mode: { type: 'string', enum: ['Any', 'Single-player', 'Multiplayer', 'Co-op'] },
      search_keywords: { type: 'string', description: '10 to 25 keywords describing the ideal game' } }),
    system: "You translate a player's description of the game they want into a structured search profile for a Steam game recommender. Choose desired_tags and avoid_tags only from the provided Steam tag list. Only include avoid_tags the player clearly implies. Use 'Any' for difficulty or mode when the description does not say. search_keywords should include synonyms of the traits (for example: exploration, open world, discover).",
  },
  fit: {
    name: 'game_fit',
    schema: obj({ evaluations: { type: 'array', items: obj({
      appid: { type: 'integer' }, fit_score: { type: 'integer', description: '0 to 100' },
      why_it_fits: { type: 'string', description: '1 to 2 sentences tied to the player profile' },
      watch_out: { type: 'string', description: 'One sentence on a possible mismatch or drawback' },
      best_for: { type: 'string', description: 'A short phrase describing who will enjoy it most' } }) } }),
    system: "You evaluate how well Steam games match a player's preferences. Judge each game only from the facts provided for it; do not add outside claims about the game. Score fit from 0 to 100, where 90+ is an excellent match on most stated traits and below 50 is a poor match. Be discerning and differentiate scores. Return one evaluation per game, using its appid.",
  },
  pulse: {
    name: 'market_pulse',
    schema: obj({ headline: { type: 'string', description: '12 words or fewer' },
                  insights: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
                  movers: { type: 'string', description: '1 to 2 sentences on the biggest risers, fallers or new entries' },
                  takeaway: { type: 'string', description: 'One sentence of advice for a game developer' } }),
    system: "You are a games industry analyst summarizing live Steam player data. Use only the numbers provided. 'current_players' is right now, 'peak_today' is today's peak, 'rank_change' is positions gained since last week (missing means new to the chart), and 'change_vs_2025' compares today's peak (or the current count when no peak is given) with the game's peak concurrent players in a March 2025 snapshot, a single day, so treat it as a rough comparison. Games with no March 2025 value were released or added later. Mention genre patterns where the data supports them.",
  },
};
async function askOpenAI(task, facts, env) {
  if (!env.OPENAI_API_KEY) throw new HttpError(503, 'The site has no OpenAI key configured.');
  const t = TASKS[task];
  if (!t) throw new HttpError(404, 'Unknown AI task.');
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: env.OPENAI_MODEL || 'gpt-6-luna',
      messages: [{ role: 'system', content: t.system }, { role: 'user', content: JSON.stringify(facts) }],
      response_format: { type: 'json_schema', json_schema: { name: t.name, strict: true, schema: t.schema } } }),
  });
  const d = await r.json();
  if (!r.ok) throw new HttpError(502, `OpenAI error: ${(d.error || {}).message || r.status}`);
  return { model: d.model, result: JSON.parse(d.choices[0].message.content) };
}

// ---------------------------------------------------------------- router
export default {
  async fetch(request, env, ctx) {
    const headers = cors(env, request);
    if (request.method === 'OPTIONS') return new Response(null, { status: headers ? 204 : 403, headers: headers || {} });
    if (!headers) return json({ error: 'Origin not allowed.' }, 403, {});
    const url = new URL(request.url);
    const p = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);   // e.g. ['api', 'app', '730']
    const q = Object.fromEntries(url.searchParams);
    try {
      if (p[0] !== 'api') return json({ ok: true, service: 'MIS 433 Steam Game Insights API' }, 200, headers);
      const id = p[2] && /^\d+$/.test(p[2]) ? Number(p[2]) : null;
      if (['app', 'tags', 'summary', 'reviews', 'history', 'players', 'steamspy'].includes(p[1]) && id === null) throw new HttpError(400, 'An App ID is required.');
      let data;
      switch (p[1]) {
        case 'health': data = { ok: true, openai: !!env.OPENAI_API_KEY, rawg: !!env.RAWG_API_KEY, model: env.OPENAI_MODEL || 'gpt-6-luna' }; break;
        case 'search': data = await search(q.q || '', ctx); break;
        case 'app': data = await appDetails(id, ctx); break;
        case 'tags': data = await storeTags(id, ctx); break;
        case 'summary': data = await reviewSummary(id, ctx); break;
        case 'reviews': data = await fetchReviews(id, { ...q, n: Math.min(Number(q.n || 100), 400) }, ctx); break;
        case 'history': data = await reviewHistory(id, ctx); break;
        case 'players': data = { player_count: await currentPlayers(id, ctx) }; break;
        case 'steamspy': data = await steamspy(id, ctx); break;
        case 'charts': data = await mostPlayed(ctx); break;
        case 'rawg': data = await rawg(q.name || '', env, ctx); break;
        case 'ai': {
          if (request.method !== 'POST') throw new HttpError(405, 'Use POST.');
          const body = await request.text();
          if (body.length > 300000) throw new HttpError(413, 'Request too large.');
          data = await askOpenAI(p[2], JSON.parse(body), env);
          break;
        }
        default: throw new HttpError(404, 'Unknown endpoint.');
      }
      return json(data, 200, headers);
    } catch (e) {
      return json({ error: e.message || String(e) }, e.status || 500, headers);
    }
  },
};
