# Setting up Steam Game Insights

The site has three parts:

| Part | Where it lives | What it does |
|---|---|---|
| Front end | `docs/` on GitHub Pages | The four feature pages. The models run in the browser. |
| Data | `docs/data/` | Model trees, feature lists and slim game tables exported from the notebook. |
| API | `worker/` on Cloudflare Workers (free) | Proxies Steam (browsers cannot call it directly) and holds the OpenAI key. |

## 1. Export the data (once)

Run `colab/export_for_website.py` as one cell in a fresh Colab notebook. It writes the JSON files to
`My Drive/MIS433_outputs/web/`. Copy them into `docs/data/` and push.

## 2. Turn on GitHub Pages

Repo **Settings › Pages › Build and deployment**: *Deploy from a branch*, branch `main`, folder `/docs`, **Save**.
The site appears at `https://jaytea704.github.io/MIS-433-Steam-Rating-Project/`.

## 3. Deploy the API Worker

No command line needed:

1. Sign up at [dash.cloudflare.com](https://dash.cloudflare.com) (free plan).
2. **Workers & Pages › Create › Create Worker**. Name it `mis433-steam-api` and click **Deploy**.
3. Click **Edit code**, replace everything with the contents of `worker/src/index.js`, and click **Deploy**.
4. In the Worker, open **Settings › Variables and Secrets** and add:
   - `ALLOWED_ORIGINS` (text): `https://jaytea704.github.io`
   - `OPENAI_MODEL` (text): `gpt-6-luna`
   - `OPENAI_API_KEY` (secret): your OpenAI key
   - `RAWG_API_KEY` (secret, optional): adds RAWG playtime to the recommender
5. Copy the Worker's address, for example `https://mis433-steam-api.yourname.workers.dev`, and put it in
   `docs/js/config.js` as `API_BASE`.

Check it works by opening `<worker address>/api/health` with the site's origin, or just load the Popularity
Tracker page: it fills in on its own when the API is connected.

**Protect your key.** The Worker only accepts requests from the site's address and only runs the five fixed
prompts from the notebook, but anyone who visits the site can trigger them. Set a monthly spending limit in
your OpenAI account under **Settings › Limits**.

With the command line instead: `cd worker && npx wrangler deploy`, then `npx wrangler secret put OPENAI_API_KEY`.

## How the site matches the notebook

- The gradient boosting models are exported tree by tree and evaluated in JavaScript. They produce the same
  predictions as scikit-learn (checked to the last decimal on 6,000 random inputs and on 25 fixture games).
- Feature building, `explain_prediction`, `similar_games`, the review theme and term analysis, the genre
  benchmark and the recommender's TF-IDF search and scoring are line-for-line ports, also checked against
  Python output.
- The OpenAI prompts and JSON schemas are copied from the notebook into the Worker.
