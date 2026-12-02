# ============================================================================
# Website export: run this one cell in a fresh Colab session (Runtime > Run all is not needed).
# It rebuilds the cleaned dataset, loads the saved Metacritic models, retrains the Steam rating
# model exactly as in Section 5.1.1, and writes the files the website needs to
# My Drive/MIS433_outputs/web/. Takes about 3 to 5 minutes.
# ============================================================================
import os, ast, json, re, warnings
import numpy as np
import pandas as pd
import joblib
from sklearn.model_selection import train_test_split
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error
from sklearn.feature_extraction.text import TfidfVectorizer, ENGLISH_STOP_WORDS
from sklearn.metrics.pairwise import linear_kernel
warnings.filterwarnings('ignore')
RANDOM_STATE = 42

# ---------- 1. Load the raw dataset (same as Section 0) ----------
FILE_NAME = 'games_march2025_cleaned.csv'
try:
    from google.colab import drive
    drive.mount('/content/drive')
    BASE_DIR = '/content/drive/MyDrive'
except ImportError:
    BASE_DIR = os.environ.get('STEAM_DIR', '.')
DATA_PATH = os.path.join(BASE_DIR, FILE_NAME)
if not os.path.exists(DATA_PATH):
    import kagglehub
    DATA_PATH = os.path.join(kagglehub.dataset_download('artermiloff/steam-games-dataset'), FILE_NAME)
OUTPUT_DIR = os.path.join(BASE_DIR, 'MIS433_outputs')
WEB_DIR = os.path.join(OUTPUT_DIR, 'web')
os.makedirs(WEB_DIR, exist_ok=True)
raw = pd.read_csv(DATA_PATH, usecols=lambda c: c not in {'detailed_description', 'about_the_game', 'packages'})
print(f'Loaded {len(raw):,} games')

# ---------- 2. Cleaning (identical to Section 1) ----------
df = raw.copy()
def parse_list(s):
    try:
        v = ast.literal_eval(s) if isinstance(s, str) else []
        return list(v) if isinstance(v, (list, tuple)) else []
    except (ValueError, SyntaxError):
        return []
def parse_tags(s):
    try:
        v = ast.literal_eval(s) if isinstance(s, str) else {}
        return list(v.keys()) if isinstance(v, dict) else []
    except (ValueError, SyntaxError):
        return []
df['metacritic_score'] = df['metacritic_score'].where(df['metacritic_score'] > 0)
df['pct_pos_total'] = df['pct_pos_total'].where(df['pct_pos_total'] >= 0)
df['pct_pos_recent'] = df['pct_pos_recent'].where(df['pct_pos_recent'] >= 0)
df = df.drop(columns=['user_score', 'score_rank'])
for col in ['genres', 'categories', 'developers', 'publishers', 'supported_languages']:
    df[col] = df[col].apply(parse_list)
df['tags'] = df['tags'].apply(parse_tags)
bounds = df['estimated_owners'].str.split(' - ', expand=True).astype(float)
df['owners_mid'] = bounds.mean(axis=1).where(bounds[1] > 0)
df['owners_low'] = bounds[0].where(bounds[1] > 0)
df['release_date'] = pd.to_datetime(df['release_date'], errors='coerce')
df['release_year'] = df['release_date'].dt.year
df['release_month'] = df['release_date'].dt.month
df['price'] = df['price'].clip(upper=100)
df['num_screenshots'] = df['screenshots'].apply(lambda s: len(parse_list(s)))
df['num_movies'] = df['movies'].apply(lambda s: len(parse_list(s)))
df['num_languages'] = df['supported_languages'].apply(len)
df['desc_length'] = df['short_description'].fillna('').str.len()
df['publisher'] = df['publishers'].apply(lambda l: l[0] if l else 'Unknown')
df['developer'] = df['developers'].apply(lambda l: l[0] if l else 'Unknown')
df['is_free'] = (df['price'] == 0)
df['is_indie'] = df['genres'].apply(lambda g: 'Indie' in g)
df = df.drop(columns=['reviews', 'screenshots', 'movies', 'header_image', 'website', 'support_url',
                      'support_email', 'metacritic_url', 'notes', 'full_audio_languages', 'estimated_owners'])
df['publisher_games'] = df['publisher'].map(df['publisher'].value_counts())
df.loc[df['publisher'] == 'Unknown', 'publisher_games'] = 1

# ---------- 3. Saved Metacritic models and feature builder (Section 3) ----------
saved = joblib.load(os.path.join(OUTPUT_DIR, 'metacritic_models.joblib'))
final = saved['final']
TOP_GENRES, TOP_CATEGORIES, TOP_TAGS = saved['TOP_GENRES'], saved['TOP_CATEGORIES'], saved['TOP_TAGS']
STORE_NUMERIC = saved['STORE_NUMERIC']

def make_features(data, include_reception):
    X = data[STORE_NUMERIC].astype(float).copy()
    X['publisher_games'] = np.log1p(X['publisher_games'])
    for prefix, col, vocab in [('genre', 'genres', TOP_GENRES), ('cat', 'categories', TOP_CATEGORIES),
                               ('tag', 'tags', TOP_TAGS)]:
        sets = data[col].apply(set)
        for item in vocab:
            X[f'{prefix}: {item}'] = sets.apply(lambda s: item in s).astype(int)
    if include_reception:
        X['pct_pos_total'] = data['pct_pos_total']
        X['log_reviews'] = np.log1p(data['num_reviews_total'].clip(lower=0))
        X['log_owners'] = np.log1p(data['owners_mid'].fillna(0))
        X['log_median_playtime'] = np.log1p(data['median_playtime_forever'])
        X['log_peak_ccu'] = np.log1p(data['peak_ccu'])
        X['log_recommendations'] = np.log1p(data['recommendations'])
    return X

model_df = df[df['metacritic_score'].notna() & df['pct_pos_total'].notna()].reset_index(drop=True)
X_A = make_features(model_df, False)[final['A']['columns']]
X_B = make_features(model_df, True)[final['B']['columns']]

# ---------- 4. Steam rating model (identical to Section 5.1.1) ----------
steam_train = df[df['num_reviews_total'] >= 50].reset_index(drop=True)
X_steam = make_features(steam_train, include_reception=False)
y_steam = steam_train['pct_pos_total']
Xs_tr, Xs_te, ys_tr, ys_te = train_test_split(X_steam, y_steam, test_size=0.2, random_state=RANDOM_STATE)
steam_model = HistGradientBoostingRegressor(max_iter=500, learning_rate=0.05, max_leaf_nodes=31,
                                            l2_regularization=1.0, random_state=RANDOM_STATE)
steam_model.fit(Xs_tr, ys_tr)
STEAM_MAE = mean_absolute_error(ys_te, steam_model.predict(Xs_te))
steam_model.fit(X_steam, y_steam)
STEAM_COLUMNS = list(X_steam.columns)
print(f'Steam rating model retrained: average error {STEAM_MAE:.1f} points')

_fit = df[(df['num_reviews_total'] >= 10) & df['owners_mid'].notna()]
OWNER_SLOPE, OWNER_INTERCEPT = np.polyfit(np.log1p(_fit['num_reviews_total']), np.log(_fit['owners_mid']), 1)

# ---------- 5. Recommender pool and search index (identical to Section 6.1.1) ----------
ADULT_TAGS = {'Sexual Content', 'Nudity', 'NSFW', 'Hentai', 'Mature'}
pool = df[(df['num_reviews_total'] >= 20) & df['pct_pos_total'].notna()].copy()
pool = pool[~pool['tags'].apply(lambda t: bool(ADULT_TAGS & set(t)))].reset_index(drop=True)
def search_text(r):
    labels = list(r['genres']) * 2 + list(r['tags'][:15]) * 2
    return ' '.join(l.replace(' ', '_').replace('-', '_') for l in labels) + ' ' + str(r['short_description'] or '')
tfidf = TfidfVectorizer(stop_words='english', min_df=2, max_features=60000, sublinear_tf=True)
TFIDF_MATRIX = tfidf.fit_transform(pool.apply(search_text, axis=1))
TAG_VOCAB = pool['tags'].explode().value_counts().head(400).index.tolist()
PRIOR_MEAN = float(pool['pct_pos_total'].mean())

# ---------- 6. Write the website files ----------
def clean(v):
    """JSON-safe values: NaN becomes null, numpy types become Python types."""
    if isinstance(v, (list, tuple)): return [clean(x) for x in v]
    if isinstance(v, dict): return {k: clean(x) for k, x in v.items()}
    if isinstance(v, (np.integer,)): return int(v)
    if isinstance(v, (np.floating, float)): return None if np.isnan(v) else float(v)
    if isinstance(v, (np.bool_,)): return bool(v)
    return v

def write(name, obj):
    path = os.path.join(WEB_DIR, name)
    with open(path, 'w') as f:
        json.dump(clean(obj), f, separators=(',', ':'), allow_nan=False)
    print(f'  {name}: {os.path.getsize(path) / 1e6:.1f} MB')

def export_hgb(model, columns):
    trees = []
    for (pred,) in model._predictors:
        n = pred.nodes
        trees.append([[-1, 0, 0, 0, 0, 1, float(v)] if leaf else [int(f), float(t), int(l), int(r), int(m), 0, 0]
                      for f, t, l, r, m, leaf, v in zip(n['feature_idx'], n['num_threshold'], n['left'], n['right'],
                                                        n['missing_go_to_left'], n['is_leaf'], n['value'])])
    return {'columns': list(columns), 'baseline': float(np.ravel(model._baseline_prediction)[0]), 'trees': trees}

print('Writing files to', WEB_DIR)
write('model_A.json', export_hgb(final['A']['model'], final['A']['columns']))
write('model_B.json', export_hgb(final['B']['model'], final['B']['columns']))
write('model_steam.json', export_hgb(steam_model, STEAM_COLUMNS))

# Label dictionaries so game lists can store small integers instead of repeated strings
GENRE_LIST = sorted(set(df['genres'].explode().dropna()))
TAG_LIST = sorted(set(df['tags'].explode().dropna()))
CAT_LIST = sorted(set(df['categories'].explode().dropna()))
gi, ti, ci = ({g: i for i, g in enumerate(L)} for L in (GENRE_LIST, TAG_LIST, CAT_LIST))

pub_counts = df['publisher'].value_counts()
bench = df[df['num_reviews_total'] >= 500]
write('meta.json', {
    'STORE_NUMERIC': STORE_NUMERIC, 'TOP_GENRES': TOP_GENRES, 'TOP_CATEGORIES': TOP_CATEGORIES, 'TOP_TAGS': TOP_TAGS,
    'MAE_META': {k: float(v['test_mae']) for k, v in final.items()}, 'STEAM_MAE': float(STEAM_MAE),
    'OWNER_SLOPE': float(OWNER_SLOPE), 'OWNER_INTERCEPT': float(OWNER_INTERCEPT),
    'MEDIANS_A': X_A.median().to_dict(), 'MEDIANS_B': X_B.median().to_dict(),
    'PUBLISHER_COUNTS': {p: int(c) for p, c in pub_counts.items() if c > 1},   # missing publishers count as 1
    'GENRE_LIST': GENRE_LIST, 'TAG_LIST': TAG_LIST, 'CAT_LIST': CAT_LIST,
    'TAG_VOCAB': TAG_VOCAB, 'PRIOR_MEAN': PRIOR_MEAN, 'GENRE_OPTIONS': sorted(TOP_GENRES),
    # Genre benchmark (Section 5.2.3): genres and rating of every game with 500+ reviews
    'BENCH': [[[gi[g] for g in r.genres], r.pct_pos_total] for r in bench[['genres', 'pct_pos_total']].itertuples()],
})

# Games with a rating, for "most similar games" (Section 5.1.3)
RATED = df[df['metacritic_score'].notna() | (df['num_reviews_total'] >= 50)]
write('rated.json', [[r.appid, r.name, r.release_year, [gi[g] for g in r.genres], [ti[t] for t in r.tags[:12]],
                      r.metacritic_score, r.pct_pos_total, r.num_reviews_total]
                     for r in RATED[['appid', 'name', 'release_year', 'genres', 'tags', 'metacritic_score',
                                     'pct_pos_total', 'num_reviews_total']].itertuples()])

# Recommender pool, split into parts under 8 MB each
rows = [[r.appid, r.name, [gi[g] for g in r.genres], [ti[t] for t in r.tags[:20]], [ci[c] for c in r.categories],
         r.price, r.pct_pos_total, r.num_reviews_total, r.median_playtime_forever, r.metacritic_score,
         r.short_description if isinstance(r.short_description, str) else '']
        for r in pool[['appid', 'name', 'genres', 'tags', 'categories', 'price', 'pct_pos_total', 'num_reviews_total',
                       'median_playtime_forever', 'metacritic_score', 'short_description']].itertuples()]
n_parts = 4
size = -(-len(rows) // n_parts)
for p in range(n_parts):
    write(f'pool_{p}.json', rows[p * size:(p + 1) * size])
vocab = sorted(tfidf.vocabulary_, key=tfidf.vocabulary_.get)
write('tfidf.json', {'vocab': vocab, 'idf': tfidf.idf_.tolist(), 'stop_words': sorted(ENGLISH_STOP_WORDS)})

# Lookup by App ID for the tracker (March 2025 peak) and the advisor (March 2025 rating)
look = df[(df['peak_ccu'] > 0) | df['pct_pos_total'].notna()]
lookup = {str(r.appid): [r.name, [gi[g] for g in r.genres], r.peak_ccu, r.release_year, r.pct_pos_total,
                          r.owners_mid, r.median_playtime_forever, [ti[t] for t in r.tags[:20]]]
          for r in look[['appid', 'name', 'genres', 'peak_ccu', 'release_year', 'pct_pos_total',
                         'owners_mid', 'median_playtime_forever', 'tags']].itertuples()}
for p in range(2):   # split by App ID parity so each file stays small
    write(f'lookup_{p}.json', {k: v for k, v in lookup.items() if int(k) % 2 == p})

# ---------- 7. Test fixtures: the website checks its own results against these ----------
fx_rows = model_df.sample(25, random_state=1)
fixtures = {'games': []}
for i in fx_rows.index:
    r = fx_rows.loc[i]
    row = {c: r[c] for c in STORE_NUMERIC + ['pct_pos_total', 'num_reviews_total', 'owners_mid',
                                              'median_playtime_forever', 'peak_ccu', 'recommendations']}
    row.update(genres=list(r['genres']), categories=list(r['categories']), tags=list(r['tags']), appid=r['appid'])
    one = fx_rows.loc[[i]]
    xa = make_features(one, False)[final['A']['columns']]
    xb = make_features(one, True)[final['B']['columns']]
    xs = make_features(one, False)[STEAM_COLUMNS]
    fixtures['games'].append({'row': row, 'pred_A': float(final['A']['model'].predict(xa)[0]),
                              'pred_B': float(final['B']['model'].predict(xb)[0]),
                              'pred_steam': float(steam_model.predict(xs)[0])})

# Explanation fixture (Section 5.1.3) for the first game
FEATURE_NAMES = {'price': 'Price', 'is_free': 'Free to play', 'release_year': 'Release year',
                 'release_month': 'Release month', 'required_age': 'Age rating', 'dlc_count': 'Number of DLCs',
                 'achievements': 'Steam achievements', 'windows': 'Windows support', 'mac': 'Mac support',
                 'linux': 'Linux support', 'num_languages': 'Languages supported', 'num_screenshots': 'Screenshots',
                 'num_movies': 'Trailers', 'desc_length': 'Store description length',
                 'publisher_games': 'Publisher catalog size', 'pct_pos_total': 'Steam review score',
                 'log_reviews': 'Number of reviews', 'log_owners': 'Estimated owners',
                 'log_median_playtime': 'Median playtime', 'log_peak_ccu': 'Peak concurrent players',
                 'log_recommendations': 'Steam recommendations'}
def nice_name(col):
    if ': ' in col:
        kind, item = col.split(': ', 1)
        return f"{ {'tag': 'Tag', 'genre': 'Genre', 'cat': 'Feature'}[kind] }: {item}"
    return FEATURE_NAMES.get(col, col)
def explain_prediction(model, X_row, X_reference, top=6):
    base = model.predict(X_row)[0]
    medians = X_reference.median()
    variants, labels = [], []
    for col in X_row.columns:
        val = X_row[col].iloc[0]
        is_binary = ': ' in col or col in ('is_free', 'windows', 'mac', 'linux')
        if is_binary and val == 1: new = 0
        elif not is_binary and pd.notna(val) and val != medians[col]: new = medians[col]
        else: continue
        v = X_row.copy(); v[col] = new
        variants.append(v); labels.append(col)
    if not variants: return pd.Series(dtype=float)
    preds = model.predict(pd.concat(variants, ignore_index=True))
    effects = pd.Series(base - preds, index=[nice_name(c) for c in labels])
    effects = effects[effects.abs() >= 0.1]
    return pd.concat([effects.nlargest(top), effects.nsmallest(top // 2)]).drop_duplicates()
one = fx_rows.iloc[[0]]
fixtures['explain_B'] = [[k, float(v)] for k, v in explain_prediction(
    final['B']['model'], make_features(one, True)[final['B']['columns']], X_B).items()]

# Recommender fixture (Section 6.1.3) with the keyword fallback profile
MODE_CATEGORIES = {'Single-player': {'Single-player'},
                   'Multiplayer': {'Multi-player', 'Online PvP', 'PvP', 'MMO', 'Cross-Platform Multiplayer', 'LAN PvP'},
                   'Co-op': {'Co-op', 'Online Co-op', 'Shared/Split Screen Co-op', 'LAN Co-op'}}
DIFFICULTY_TAGS = {'Challenging': {'Difficult', 'Souls-like', 'Hardcore', 'Unforgiving', 'Rage Inducing', 'Bullet Hell'},
                   'Relaxed': {'Relaxing', 'Casual', 'Cozy', 'Family Friendly', 'Wholesome', 'Cute'}}
PLAYTIME_BANDS = {'Short (under 10 hours)': (0, 10), 'Medium (10 to 40 hours)': (10, 40), 'Long (40+ hours)': (40, 10000)}
pool['tag_set'] = pool['tags'].apply(lambda t: set(t[:20]))
pool['cat_set'] = pool['categories'].apply(set)
pool['playtime_hours'] = (pool['median_playtime_forever'] / 60).where(pool['median_playtime_forever'] > 0)
pool['quality'] = (pool['pct_pos_total'] * pool['num_reviews_total'] + PRIOR_MEAN * 50) / (pool['num_reviews_total'] + 50)
def keyword_profile(description):
    text = description.lower()
    tags = [t for t in TAG_VOCAB if re.search(r'\b' + re.escape(t.lower()) + r'\b', text)][:8]
    return {'summary': description, 'key_traits': tags[:5], 'desired_tags': tags, 'avoid_tags': [],
            'inferred_genres': [], 'inferred_difficulty': 'Any', 'inferred_mode': 'Any', 'search_keywords': description}
def resolve(u, i): return (u, 'you') if u and u != 'Any' else (i or 'Any', 'AI-inferred')
def difficulty_fit(tags, level):
    if level == 'Any': return 1.0
    hard, easy = bool(DIFFICULTY_TAGS['Challenging'] & tags), bool(DIFFICULTY_TAGS['Relaxed'] & tags)
    if level == 'Challenging': return 1.0 if hard else (0.2 if easy else 0.5)
    if level == 'Relaxed': return 1.0 if easy else (0.1 if hard else 0.5)
    return 0.4 if hard else 1.0
def playtime_fit(hours, band):
    if band == 'Any': return 1.0
    if pd.isna(hours): return 0.5
    lo, hi = PLAYTIME_BANDS[band]
    return 1.0 if lo <= hours < hi else 0.2
def find_candidates(prefs, profile, n=12):
    c = pool
    genres = prefs.get('genres') or []
    if genres: c = c[c['genres'].apply(lambda g: bool(set(genres) & set(g)))]
    if prefs.get('max_price') is not None: c = c[c['price'] <= prefs['max_price']]
    mode, _ = resolve(prefs.get('mode'), 'Any')
    if mode != 'Any': c = c[c['cat_set'].apply(lambda s: bool(MODE_CATEGORIES[mode] & s))]
    if prefs.get('min_rating'): c = c[c['pct_pos_total'] >= prefs['min_rating']]
    if profile['avoid_tags']: c = c[~c['tag_set'].apply(lambda s: bool(set(profile['avoid_tags']) & s))]
    if c.empty: return c
    query = ' '.join([profile['search_keywords'], ' '.join(profile['key_traits']), prefs.get('description', '')] +
                     [t.replace(' ', '_').replace('-', '_') for t in profile['desired_tags'] + genres] * 2)
    sims = linear_kernel(tfidf.transform([query]), TFIDF_MATRIX[c.index]).ravel()
    c = c.assign(similarity=sims)
    want = set(profile['desired_tags'])
    difficulty, _ = resolve(prefs.get('difficulty'), profile['inferred_difficulty'])
    soft_mode, _ = resolve(prefs.get('mode'), profile['inferred_mode'])
    c['content_part'] = c['similarity'].rank(pct=True)
    c['tag_part'] = c['tag_set'].apply(lambda s: len(want & s) / len(want)) if want else 0.5
    c['quality_part'] = (c['quality'] - 50).clip(lower=0) / 50
    mode_fit = lambda cats: 1.0 if soft_mode == 'Any' or MODE_CATEGORIES[soft_mode] & cats else 0.3
    c['soft_part'] = [(difficulty_fit(t, difficulty) + playtime_fit(h, prefs.get('playtime', 'Any')) + mode_fit(m)) / 3
                      for t, h, m in zip(c['tag_set'], c['playtime_hours'], c['cat_set'])]
    c['popularity_part'] = np.log1p(c['num_reviews_total']).rank(pct=True)
    c['match_score'] = 100 * (0.35 * c['content_part'] + 0.25 * c['tag_part'] + 0.15 * c['quality_part'] +
                              0.15 * c['soft_part'] + 0.10 * c['popularity_part'])
    c = c[c['similarity'] > 0] if (c['similarity'] > 0).sum() >= n else c
    return c.sort_values('match_score', ascending=False).head(n)
fixtures['recommend'] = []
for prefs in [{'description': 'I want an immersive RPG with challenging combat, exploration, and a good story.',
               'max_price': 40, 'playtime': 'Any', 'mode': 'Any', 'difficulty': 'Any', 'min_rating': 0, 'genres': []},
              {'description': 'Something cozy to play with my partner, building and decorating together.',
               'genres': ['Simulation', 'Casual', 'Indie'], 'max_price': 25, 'mode': 'Co-op', 'difficulty': 'Relaxed',
               'min_rating': 85, 'playtime': 'Any'}]:
    prof = keyword_profile(prefs['description'])
    top = find_candidates(prefs, prof)
    fixtures['recommend'].append({'prefs': prefs, 'profile': prof,
                                  'top': [[int(a), float(s), float(m)] for a, s, m in
                                          zip(top['appid'], top['similarity'], top['match_score'])]})
write('fixtures.json', fixtures)
print('Done. All website files are in', WEB_DIR)
