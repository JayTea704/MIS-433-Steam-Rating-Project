// Browser port of the notebook's model code: feature building (make_features),
// gradient boosting prediction, explain_prediction and similar_games.

export function predictHGB(model, x) {
  // x: array of numbers (NaN allowed) in model.columns order
  let sum = model.baseline;
  for (const nodes of model.trees) {
    let i = 0;
    for (;;) {
      const n = nodes[i];
      if (n[5] === 1) { sum += n[6]; break; }
      const v = x[n[0]];
      i = Number.isNaN(v) ? (n[4] ? n[2] : n[3]) : (v <= n[1] ? n[2] : n[3]);
    }
  }
  return sum;
}

const BINARY_NUMERIC = new Set(['is_free', 'windows', 'mac', 'linux']);
const log1p = (v) => Math.log1p(v);
const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

// row: plain object in the cleaned-dataset format (see notebook build_game_row / build_concept_row)
export function makeFeatures(row, meta, includeReception) {
  const f = {};
  for (const c of meta.STORE_NUMERIC) {
    let v = row[c];
    if (typeof v === 'boolean') v = v ? 1 : 0;
    f[c] = num(v);
  }
  f.publisher_games = log1p(f.publisher_games);
  const sets = { genre: new Set(row.genres || []), cat: new Set(row.categories || []), tag: new Set(row.tags || []) };
  for (const [prefix, vocab] of [['genre', meta.TOP_GENRES], ['cat', meta.TOP_CATEGORIES], ['tag', meta.TOP_TAGS]]) {
    for (const item of vocab) f[`${prefix}: ${item}`] = sets[prefix].has(item) ? 1 : 0;
  }
  if (includeReception) {
    f.pct_pos_total = num(row.pct_pos_total);
    f.log_reviews = log1p(Math.max(num(row.num_reviews_total) || 0, 0));
    const owners = num(row.owners_mid);
    f.log_owners = log1p(Number.isNaN(owners) ? 0 : owners);
    f.log_median_playtime = log1p(num(row.median_playtime_forever));
    f.log_peak_ccu = log1p(num(row.peak_ccu));
    f.log_recommendations = log1p(num(row.recommendations));
  }
  return f;
}

export const vectorize = (features, columns) => columns.map((c) => (c in features ? features[c] : NaN));

const FEATURE_NAMES = {
  price: 'Price', is_free: 'Free to play', release_year: 'Release year', release_month: 'Release month',
  required_age: 'Age rating', dlc_count: 'Number of DLCs', achievements: 'Steam achievements',
  windows: 'Windows support', mac: 'Mac support', linux: 'Linux support', num_languages: 'Languages supported',
  num_screenshots: 'Screenshots', num_movies: 'Trailers', desc_length: 'Store description length',
  publisher_games: 'Publisher catalog size', pct_pos_total: 'Steam review score', log_reviews: 'Number of reviews',
  log_owners: 'Estimated owners', log_median_playtime: 'Median playtime', log_peak_ccu: 'Peak concurrent players',
  log_recommendations: 'Steam recommendations',
};
export function niceName(col) {
  const i = col.indexOf(': ');
  if (i > 0) return `${{ tag: 'Tag', genre: 'Genre', cat: 'Feature' }[col.slice(0, i)]}: ${col.slice(i + 2)}`;
  return FEATURE_NAMES[col] || col;
}

// explain_prediction: change in prediction when each present feature is set to a typical value
export function explainPrediction(model, x, medians, top = 6) {
  const base = predictHGB(model, x);
  const effects = [];
  model.columns.forEach((col, j) => {
    const val = x[j];
    const isBinary = col.includes(': ') || BINARY_NUMERIC.has(col);
    let nv;
    if (isBinary && val === 1) nv = 0;
    else if (!isBinary && !Number.isNaN(val) && val !== medians[col]) nv = medians[col];
    else return;
    const v = x.slice(); v[j] = nv;
    const e = base - predictHGB(model, v);
    if (Math.abs(e) >= 0.1) effects.push([niceName(col), e]);
  });
  // pandas nlargest / nsmallest keep the first occurrence order on ties; a stable sort matches that
  const largest = [...effects].sort((a, b) => b[1] - a[1]).slice(0, top);
  const smallest = [...effects].sort((a, b) => a[1] - b[1]).slice(0, Math.floor(top / 2));
  // the notebook's Series.drop_duplicates() removes repeated values, so dedupe on the effect size
  const seen = new Set(); const out = [];
  for (const e of [...largest, ...smallest]) if (!seen.has(e[1])) { seen.add(e[1]); out.push(e); }
  return out;
}

// similar_games: Jaccard similarity on genres + top 12 tags
export function similarGames(rated, genres, tags, excludeAppid = null, n = 5) {
  const target = new Set([...genres, ...tags.slice(0, 12)]);
  if (!target.size) return [];
  const scored = [];
  for (const g of rated) {
    if (g.appid === excludeAppid) continue;
    const s = g.labels;
    let inter = 0;
    for (const t of s) if (target.has(t)) inter++;
    const union = target.size + s.size - inter;
    scored.push({ ...g, similarity: s.size ? inter / union : 0 });
  }
  scored.sort((a, b) => b.similarity - a.similarity || b.num_reviews_total - a.num_reviews_total);
  return scored.slice(0, n);
}

export function steamLabel(pct, n = null) {
  if (pct === null || pct === undefined || Number.isNaN(pct) || (n !== null && n < 10)) return 'Too few reviews';
  if (pct >= 95 && (n ?? 500) >= 500) return 'Overwhelmingly Positive';
  if (pct >= 80) return 'Very Positive';
  if (pct >= 70) return 'Mostly Positive';
  if (pct >= 40) return 'Mixed';
  if (pct >= 20) return 'Mostly Negative';
  return 'Negative';
}
