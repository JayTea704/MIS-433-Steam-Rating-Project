// Port of build_game_row and build_concept_row (notebook Section 5.1.2).
import { api, findApp } from './api.js';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const month = (s) => MONTHS[s.slice(0, 3).toLowerCase()];
// Steam release dates look like "4 Sep, 2025", "Sep 4, 2025", "Sep 2025" or "2025"; anything else counts as today
export function parseRelease(s) {
  s = (s || '').trim();
  let m;
  if ((m = s.match(/^(\d{1,2}) ([A-Za-z]{3,})\.?,? (\d{4})$/)) && month(m[2]) !== undefined) return new Date(+m[3], month(m[2]), +m[1]);
  if ((m = s.match(/^([A-Za-z]{3,})\.? (\d{1,2}),? (\d{4})$/)) && month(m[1]) !== undefined) return new Date(+m[3], month(m[1]), +m[2]);
  if ((m = s.match(/^([A-Za-z]{3,}),? (\d{4})$/)) && month(m[1]) !== undefined) return new Date(+m[2], month(m[1]), 1);
  if ((m = s.match(/^(\d{4})$/))) return new Date(+m[1], 0, 1);
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return new Date(+m[1], +m[2] - 1, +m[3]);
  return null;
}
export function countLanguages(html) {
  const text = (html || '').split('<br>')[0].replace(/<[^>]+>/g, '').replaceAll('*', '');
  return text.split(',').filter((l) => l.trim()).length;
}
const pubGames = (meta, publisher) => meta.PUBLISHER_COUNTS[publisher] || 1;
export const estimateOwners = (meta, n) => Math.exp(meta.OWNER_INTERCEPT + meta.OWNER_SLOPE * Math.log1p(n));

export async function buildGameRow(query, meta, lookup, onStep = () => {}) {
  onStep('Finding the game on Steam...');
  const [appid] = await findApp(query);
  onStep('Reading the store page, tags, reviews and player data...');
  const [d, liveTags, summary, spy] = await Promise.all([api.app(appid), api.tags(appid), api.summary(appid), api.steamspy(appid)]);
  const known = lookup.get(appid) || null;
  const tags = liveTags.length ? liveTags : (known ? known.tags : []);
  const priceInfo = d.price_overview || {};
  const price = (priceInfo.initial || priceInfo.final || 0) / 100;
  const release = parseRelease((d.release_date || {}).date) || new Date();
  const publisher = (d.publishers && d.publishers[0]) || 'Unknown';
  const nReviews = summary.total_reviews;
  const owners = known && known.owners_mid !== null ? known.owners_mid : (nReviews ? estimateOwners(meta, nReviews) : NaN);
  const peak = spy.ccu || (await api.players(appid).catch(() => null)) || (known ? known.peak_ccu : 0);
  const playtime = spy.median_forever || (known ? known.median_playtime_forever : 0);
  const row = {
    appid, name: d.name, price: Math.min(price, 100), is_free: !!d.is_free,
    release_year: release.getFullYear(), release_month: release.getMonth() + 1,
    required_age: parseInt(String(d.required_age ?? 0).replace(/^\+|\+$/g, ''), 10) || 0, dlc_count: (d.dlc || []).length,
    achievements: (d.achievements || {}).total || 0,
    windows: !!(d.platforms || {}).windows, mac: !!(d.platforms || {}).mac, linux: !!(d.platforms || {}).linux,
    num_languages: countLanguages(d.supported_languages), num_screenshots: d.screenshots_count || 0, num_movies: d.movies_count || 0,
    desc_length: [...(d.short_description || '')].length, publisher_games: pubGames(meta, publisher),
    genres: (d.genres || []).map((g) => g.description), categories: (d.categories || []).map((c) => c.description), tags,
    pct_pos_total: summary.pct_positive ?? NaN, num_reviews_total: nReviews, owners_mid: owners,
    median_playtime_forever: playtime || 0, peak_ccu: peak || 0, recommendations: (d.recommendations || {}).total || 0,
  };
  const info = { appid, name: d.name, image: d.header_image, publisher, developer: (d.developers || ['Unknown'])[0],
                 release: (d.release_date || {}).date || '', price, actual_meta: (d.metacritic || {}).score ?? null, summary,
                 in_dataset: !!known, tags_source: liveTags.length ? 'store page' : 'dataset', description: d.short_description || '' };
  return [row, info];
}

export function buildConceptRow(c, meta) {
  const now = new Date();
  const split = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : [...v]);
  const price = Number(c.price);
  const publisher = c.publisher || 'Unknown';
  const row = {
    appid: -1, name: c.name, price: Math.min(price, 100), is_free: price === 0, release_year: now.getFullYear(),
    release_month: now.getMonth() + 1, required_age: 0, dlc_count: 0, achievements: Number(c.achievements),
    windows: c.platforms.includes('windows'), mac: c.platforms.includes('mac'), linux: c.platforms.includes('linux'),
    num_languages: Number(c.num_languages), num_screenshots: 8, num_movies: 1, desc_length: [...(c.description || '')].length,
    publisher_games: pubGames(meta, publisher), genres: split(c.genres), categories: split(c.categories), tags: split(c.tags),
    pct_pos_total: NaN, num_reviews_total: 0, owners_mid: NaN, median_playtime_forever: 0, peak_ccu: 0, recommendations: 0,
  };
  const info = { appid: null, name: c.name, image: null, publisher, developer: '', release: 'Concept', price,
                 actual_meta: null, summary: null, in_dataset: false, description: c.description || '' };
  return [row, info];
}
