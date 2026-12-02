// Port of the Review Improvement Advisor analysis (notebook Sections 5.2.1 to 5.2.3).
import { api } from './api.js';
import { pyRound } from './ui.js';

export function cleanReview(text) {
  text = (text || '').replace(/\[\/?[a-zA-Z0-9*]+(=[^\]]*)?\]/g, ' ');
  text = text.replace(/https?:\/\/\S+/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

export async function collectReviews(appid, nNegative = 150, nPositive = 100, dayRange = 365) {
  const all = [];
  for (const [type, n] of [['negative', nNegative], ['positive', nPositive]]) {
    let raw = await api.reviews(appid, { type, n, sort: 'helpful', day_range: dayRange });
    if (raw.length < Math.min(20, n)) raw = await api.reviews(appid, { type, n, sort: 'recent', day_range: 365 });
    for (const r of raw) all.push({ id: r.id, voted_up: !!r.voted_up, text: cleanReview(r.review), helpful_votes: r.votes_up,
      helpful_score: r.weighted_vote_score, hours_at_review: r.playtime_at_review / 60, refunded: r.refunded,
      early_access: r.early_access, date: r.timestamp_created });
  }
  const seen = new Set();
  return all.filter((r) => { if (seen.has(r.id)) return false; seen.add(r.id); return true; })
            .filter((r) => [...r.text].length >= 20);
}

export const THEMES = {
  'Performance & optimization': /\b(?:fps|frame ?rate|stutter\w*|lag\w*|optimi[sz]\w*|performance|loading|load times?|gpu|cpu|vram)\b/,
  'Bugs & stability': /\b(?:bug\w*|glitch\w*|crash\w*|broken|freez\w*|soft ?lock\w*|corrupt\w*|unplayable)\b/,
  'Price, DLC & monetization': /\b(?:price\w*|overpriced|dlc\w*|microtransaction\w*|monetiz\w*|cash ?grab|money|greed\w*|refund\w*|worth|full price|sale)\b/,
  'Content & replayability': /\b(?:content|short|repetitive|repetition|grind\w*|endgame|end ?game|replay\w*|variety|boring|empty|shallow)\b/,
  'Gameplay & balance': /\b(?:balanc\w*|difficult\w*|too hard|too easy|combat|mechanic\w*|unfair|ai|enemies|strategy|depth)\b/,
  'UI, controls & onboarding': /\b(?:ui|interface|menus?|controls?|keybind\w*|controller|tutorial\w*|clunky|camera|confusing|unintuitive)\b/,
  'Story & world': /\b(?:story|stories|writing|characters?|lore|ending|narrative|plot|world|atmosphere)\b/,
  'Multiplayer & servers': /\b(?:servers?|multiplayer|matchmaking|online|co-?op|cheat\w*|hackers?|toxic|connection|disconnect\w*)\b/,
  'Art, audio & visuals': /\b(?:graphics|visuals?|art ?style|art|music|soundtrack|sound|audio|beautiful|gorgeous|animations?)\b/,
  'Updates & developer support': /\b(?:updates?|patch\w*|devs?|developers?|support|abandon\w*|roadmap|early access|listen\w*)\b/,
};
const EXTRA_STOP = ['game', 'games', 'play', 'played', 'playing', 'just', 'like', 'really', 'feel', 'feels', 'lot', 'time', 'hours',
  'hour', 'good', 'bad', 'make', 'makes', 'way', 'thing', 'things', 'want', 'did', 'does', 'don', 've', 'll', 'note', 'review',
  'recommend', 'people', 'actually', 'pretty', 'bit'];

// CountVectorizer(token_pattern=r'(?u)\b[a-zA-Z][a-zA-Z]+\b'): whole word runs made only of ASCII letters
const WORD = /[\p{L}\p{N}_]+/gu;
const tokenize = (text) => (text.toLowerCase().match(WORD) || []).filter((w) => w.length >= 2 && /^[a-z]+$/.test(w));
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

export function analyzeReviews(reviews, englishStopWords) {
  const neg = reviews.filter((r) => !r.voted_up), pos = reviews.filter((r) => r.voted_up);
  const themes = Object.entries(THEMES).map(([name, re]) => {
    const n = mean(neg.map((r) => (re.test(r.text.toLowerCase()) ? 1 : 0))) * 100;
    const p = mean(pos.map((r) => (re.test(r.text.toLowerCase()) ? 1 : 0))) * 100;
    const nn = Number.isNaN(n) ? 0 : n, pp = Number.isNaN(p) ? 0 : p;
    return { theme: name, negative: nn, positive: pp, gap: nn - pp };
  });

  let terms = [];
  if (neg.length >= 5 && pos.length >= 5) {
    const stop = new Set([...englishStopWords, ...EXTRA_STOP]);
    const docs = reviews.map((r) => {
      const toks = tokenize(r.text).filter((t) => !stop.has(t));
      const grams = new Set(toks);
      for (let i = 0; i + 1 < toks.length; i++) grams.add(`${toks[i]} ${toks[i + 1]}`);
      return grams;
    });
    const df = new Map();
    for (const d of docs) for (const g of d) df.set(g, (df.get(g) || 0) + 1);
    const vocab = [...df.keys()].filter((g) => df.get(g) >= 3).sort();
    const negC = new Map(), posC = new Map();
    reviews.forEach((r, i) => { const m = r.voted_up ? posC : negC; for (const g of docs[i]) if (df.get(g) >= 3) m.set(g, (m.get(g) || 0) + 1); });
    terms = vocab.map((t) => {
      const nc = negC.get(t) || 0, pc = posC.get(t) || 0;
      return { term: t, neg_share: nc / Math.max(neg.length, 1) * 100, pos_share: pc / Math.max(pos.length, 1) * 100,
               log_odds: Math.log((nc + 1) / (neg.length + 2)) - Math.log((pc + 1) / (pos.length + 2)) };
    }).filter((t) => t.neg_share >= 4).sort((a, b) => b.log_odds - a.log_odds).slice(0, 15);
  }

  const hn = neg.map((r) => r.hours_at_review), hp = pos.map((r) => r.hours_at_review);
  const stats = {
    reviews_analyzed: reviews.length, negative_sampled: neg.length, positive_sampled: pos.length,
    median_hours_negative: neg.length ? pyRound(median(hn), 1) : null,
    median_hours_positive: pos.length ? pyRound(median(hp), 1) : null,
    pct_negative_under_2h: neg.length ? pyRound(mean(hn.map((h) => (h < 2 ? 1 : 0))) * 100, 1) : null,
    pct_negative_refunded: neg.length ? pyRound(mean(neg.map((r) => (r.refunded ? 1 : 0))) * 100, 1) : null,
  };
  return { themes, terms, stats };
}

export function benchmarkRating(appid, genres, currentPct, meta, lookup) {
  const out = { peer_genre: null, peer_count: 0, peer_median: null, percentile: null, march_2025_pct: null };
  const known = lookup.get(appid);
  if (known) out.march_2025_pct = known.pct_pos_total;
  const primary = genres.find((g) => !['Indie', 'Free To Play', 'Early Access'].includes(g)) ?? genres[0] ?? null;
  if (primary === null || currentPct === null || currentPct === undefined) return out;
  const gIdx = meta.GENRE_LIST.indexOf(primary);
  const peers = meta.BENCH.filter(([gs, pct]) => gs.includes(gIdx) && pct !== null).map(([, pct]) => pct);
  out.peer_genre = primary; out.peer_count = peers.length;
  if (peers.length) {
    out.peer_median = pyRound(median(peers), 1);
    out.percentile = pyRound(mean(peers.map((p) => (p < currentPct ? 1 : 0))) * 100, 0);
  }
  return out;
}

// Monthly review history, resampled to calendar months like the notebook's resample('MS')
export function monthlyHistory(rollups) {
  const byMonth = new Map();
  for (const r of rollups) {
    const d = new Date(r.date * 1000);
    const key = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const m = byMonth.get(key) || { up: 0, down: 0 };
    m.up += r.up; m.down += r.down; byMonth.set(key, m);
  }
  if (!byMonth.size) return [];
  const keys = [...byMonth.keys()].sort((a, b) => a - b);
  const out = [];
  for (let t = keys[0]; t <= keys.at(-1);) {
    const m = byMonth.get(t) || { up: 0, down: 0 };
    const total = m.up + m.down;
    out.push({ month: t, up: m.up, down: m.down, total, pct_positive: total > 0 ? 100 * m.up / total : NaN });
    const d = new Date(t); t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return out;
}
