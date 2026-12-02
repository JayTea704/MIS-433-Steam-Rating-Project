// Loads the exported dataset files from docs/data/ and decodes them into plain objects.
let loader = async (name) => {
  const r = await fetch(new URL(`../data/${name}`, import.meta.url));
  if (!r.ok) throw new Error(`Could not load ${name} (HTTP ${r.status}). Has the data been exported yet?`);
  return r.json();
};
export const setLoader = (fn) => { loader = fn; };   // used by the Node tests

const cache = new Map();
const once = (key, fn) => { if (!cache.has(key)) cache.set(key, fn().catch((e) => { cache.delete(key); throw e; })); return cache.get(key); };

export const getMeta = () => once('meta', () => loader('meta.json'));
export const getModel = (key) => once(`model_${key}`, () => loader(`model_${key}.json`));

export const getRated = () => once('rated', async () => {
  const [meta, rows] = await Promise.all([getMeta(), loader('rated.json')]);
  return rows.map(([appid, name, year, g, t, meta_score, pct, nrev]) => {
    const genres = g.map((i) => meta.GENRE_LIST[i]);
    const tags = t.map((i) => meta.TAG_LIST[i]);
    return { appid, name, release_year: year, genres, tags, metacritic_score: meta_score, pct_pos_total: pct,
             num_reviews_total: nrev, labels: new Set([...genres, ...tags]) };
  });
});

export const getLookup = () => once('lookup', async () => {
  const [meta, a, b] = await Promise.all([getMeta(), loader('lookup_0.json'), loader('lookup_1.json')]);
  const out = new Map();
  for (const part of [a, b]) {
    for (const [k, [name, g, peak, year, pct, owners, playtime, t]] of Object.entries(part)) {
      out.set(Number(k), { name, genres: g.map((i) => meta.GENRE_LIST[i]), peak_ccu: peak, release_year: year,
                           pct_pos_total: pct, owners_mid: owners, median_playtime_forever: playtime,
                           tags: t.map((i) => meta.TAG_LIST[i]) });
    }
  }
  return out;
});

export const getPool = (onProgress) => once('pool', async () => {
  const meta = await getMeta();
  let done = 0;
  const parts = await Promise.all([0, 1, 2, 3].map((p) => loader(`pool_${p}.json`).then((x) => { onProgress?.(++done, 5); return x; })));
  const tfidf = await loader('tfidf.json'); onProgress?.(5, 5);
  const games = parts.flat().map(([appid, name, g, t, c, price, pct, nrev, playtime, metaScore, desc]) => ({
    appid, name, genres: g.map((i) => meta.GENRE_LIST[i]), tags: t.map((i) => meta.TAG_LIST[i]),
    categories: c.map((i) => meta.CAT_LIST[i]), price, pct_pos_total: pct, num_reviews_total: nrev,
    median_playtime_forever: playtime, metacritic_score: metaScore, short_description: desc,
  }));
  return { games, tfidf };
});
