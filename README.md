# MIS 433 Final Project: What Drives a Steam Game's Critic Rating?

John Bedlington and Jackson · MIS 433: Python for Predictive Data Analytics · Western Washington University

We analyzed 89,618 Steam games from the [Steam Games Dataset 2025](https://www.kaggle.com/datasets/artermiloff/steam-games-dataset) to find what separates well-reviewed games from poorly reviewed ones. We then built a gradient boosting model that estimates a game's Metacritic score (average error of 5.1 points with player reviews, 6.1 from the store page alone), and an application that connects the model to the live Steam API and OpenAI.

- **Project website:** https://jaytea704.github.io/MIS-433-Steam-Rating-Project/
- **Notebook:** [`Final-MIS-433-Analysis-and-Model.ipynb`](Final-MIS-433-Analysis-and-Model.ipynb)

## Application features

| # | Feature | Owner |
|---|---|---|
| 1 | Rating Estimator | John |
| 2 | Game Recommender | Jackson |
| 3 | Live Popularity Tracker | Jackson |
| 4 | Then vs. Now (bonus) | Jackson |
| 5 | Review Improvement Advisor | John |

## Running the notebook

Open it in Google Colab. Add `OPENAI_API_KEY` (and optionally `RAWG_API_KEY`) under Colab Secrets. The dataset downloads automatically from Kaggle if it is not in your Drive.

The website source is `docs/index.html`, served by GitHub Pages from the `main` branch's `/docs` folder.
