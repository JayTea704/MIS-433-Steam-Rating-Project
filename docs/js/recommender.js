// Browser port of Section 6.1: search index, keyword fallback profile and candidate scoring.
export const MODE_CATEGORIES = {
  'Single-player': new Set(['Single-player']),
  Multiplayer: new Set(['Multi-player', 'Online PvP', 'PvP', 'MMO', 'Cross-Platform Multiplayer', 'LAN PvP']),
  'Co-op': new Set(['Co-op', 'Online Co-op', 'Shared/Split Screen Co-op', 'LAN Co-op']),
};
const DIFFICULTY_TAGS = {
  Challenging: new Set(['Difficult', 'Souls-like', 'Hardcore', 'Unforgiving', 'Rage Inducing', 'Bullet Hell']),
  Relaxed: new Set(['Relaxing', 'Casual', 'Cozy', 'Family Friendly', 'Wholesome', 'Cute']),
};
export const PLAYTIME_BANDS = { 'Short (under 10 hours)': [0, 10], 'Medium (10 to 40 hours)': [10, 40], 'Long (40+ hours)': [40, 10000] };
const intersects = (a, b) => { for (const x of a) if (b.has(x)) return true; return false; };
const underscore = (l) => l.replaceAll(' ', '_').replaceAll('-', '_');

// ---- TF-IDF identical to sklearn TfidfVectorizer(stop_words='english', sublinear_tf=True) ----
const TOKEN = /[\p{L}\p{N}_]{2,}/gu;   // sklearn's default token pattern (?u)\b\w\w+\b
export class Tfidf {
  constructor({ vocab, idf, stop_words }) {
    this.index = new Map(vocab.map((t, i) => [t, i]));
    this.idf = idf;
    this.stop = new Set(stop_words);
  }
  vector(text) {
    const counts = new Map();
    for (const tok of text.toLowerCase().match(TOKEN) || []) {
      if (this.stop.has(tok)) continue;
      const i = this.index.get(tok);
      if (i !== undefined) counts.set(i, (counts.get(i) || 0) + 1);
    }
    const v = new Map();
    let norm = 0;
    for (const [i, c] of counts) { const w = (1 + Math.log(c)) * this.idf[i]; v.set(i, w); norm += w * w; }
    norm = Math.sqrt(norm);
    if (norm > 0) for (const [i, w] of v) v.set(i, w / norm);
    return v;
  }
}
export const dot = (a, b) => { let s = 0; const [x, y] = a.size < b.size ? [a, b] : [b, a]; for (const [i, w] of x) { const u = y.get(i); if (u) s += w * u; } return s; };

export function searchText(g) {
  const labels = [...g.genres, ...g.genres, ...g.tags.slice(0, 15), ...g.tags.slice(0, 15)];
  return `${labels.map(underscore).join(' ')} ${g.short_description || ''}`;
}

// Build the pool exactly as Section 6.1.1 (the export already applied the review and adult-content filters)
export function preparePool(games, tfidf, priorMean) {
  for (const g of games) {
    g.tag_set = new Set(g.tags.slice(0, 20));
    g.cat_set = new Set(g.categories);
    g.playtime_hours = g.median_playtime_forever > 0 ? g.median_playtime_forever / 60 : NaN;
    g.quality = (g.pct_pos_total * g.num_reviews_total + priorMean * 50) / (g.num_reviews_total + 50);
    g.vec = tfidf.vector(searchText(g));
  }
  return games;
}

export function keywordProfile(description, tagVocab) {
  const text = description.toLowerCase();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tags = tagVocab.filter((t) => new RegExp(`\\b${esc(t.toLowerCase())}\\b`).test(text)).slice(0, 8);
  return { summary: description || 'No description provided.', key_traits: tags.slice(0, 5), desired_tags: tags,
           avoid_tags: [], inferred_genres: [], inferred_difficulty: 'Any', inferred_mode: 'Any',
           search_keywords: description, source: 'keyword matching' };
}

export const resolve = (user, inferred) => (user && user !== 'Any' ? [user, 'you'] : [inferred || 'Any', 'AI-inferred']);

function difficultyFit(tags, level) {
  if (level === 'Any') return 1.0;
  const hard = intersects(DIFFICULTY_TAGS.Challenging, tags), easy = intersects(DIFFICULTY_TAGS.Relaxed, tags);
  if (level === 'Challenging') return hard ? 1.0 : (easy ? 0.2 : 0.5);
  if (level === 'Relaxed') return easy ? 1.0 : (hard ? 0.1 : 0.5);
  return hard ? 0.4 : 1.0;
}
function playtimeFit(hours, band) {
  if (band === 'Any' || !band) return 1.0;
  if (Number.isNaN(hours)) return 0.5;
  const [lo, hi] = PLAYTIME_BANDS[band];
  return lo <= hours && hours < hi ? 1.0 : 0.2;
}
// pandas Series.rank(pct=True) with the default 'average' tie method
function pctRank(values) {
  const idx = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
  const ranks = new Array(values.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && values[idx[j + 1]] === values[idx[i]]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k]] = r / values.length;
    i = j + 1;
  }
  return ranks;
}

export function findCandidates(pool, tfidf, prefs, profile, n = 12) {
  let c = pool;
  const genres = prefs.genres || [];
  if (genres.length) { const gs = new Set(genres); c = c.filter((g) => g.genres.some((x) => gs.has(x))); }
  if (prefs.max_price !== null && prefs.max_price !== undefined) c = c.filter((g) => g.price <= prefs.max_price);
  const [mode] = resolve(prefs.mode, 'Any');
  if (mode !== 'Any') c = c.filter((g) => intersects(MODE_CATEGORIES[mode], g.cat_set));
  if (prefs.min_rating) c = c.filter((g) => g.pct_pos_total >= prefs.min_rating);
  if (profile.avoid_tags.length) { const av = new Set(profile.avoid_tags); c = c.filter((g) => !intersects(av, g.tag_set)); }
  if (!c.length) return [];

  const repeated = [...profile.desired_tags, ...genres].map(underscore);
  const query = [profile.search_keywords, profile.key_traits.join(' '), prefs.description || '', ...repeated, ...repeated].join(' ');
  const qv = tfidf.vector(query);
  const want = new Set(profile.desired_tags);
  const [difficulty] = resolve(prefs.difficulty, profile.inferred_difficulty);
  const [softMode] = resolve(prefs.mode, profile.inferred_mode);
  const sims = c.map((g) => dot(qv, g.vec));
  const content = pctRank(sims);
  const popularity = pctRank(c.map((g) => Math.log1p(g.num_reviews_total)));
  let scored = c.map((g, i) => {
    let inter = 0; for (const t of want) if (g.tag_set.has(t)) inter++;
    const tagPart = want.size ? inter / want.size : 0.5;
    const qualityPart = Math.max(g.quality - 50, 0) / 50;
    const modeFit = softMode === 'Any' || intersects(MODE_CATEGORIES[softMode], g.cat_set) ? 1.0 : 0.3;
    const softPart = (difficultyFit(g.tag_set, difficulty) + playtimeFit(g.playtime_hours, prefs.playtime) + modeFit) / 3;
    const match = 100 * (0.35 * content[i] + 0.25 * tagPart + 0.15 * qualityPart + 0.15 * softPart + 0.10 * popularity[i]);
    return { game: g, similarity: sims[i], match_score: match };
  });
  if (scored.filter((s) => s.similarity > 0).length >= n) scored = scored.filter((s) => s.similarity > 0);
  return scored.sort((a, b) => b.match_score - a.match_score).slice(0, n);
}
