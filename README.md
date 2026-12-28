# Respawn Weekly

**Play sharper. Stay ahead.** A fast, editorial video game blog with tips, tricks and tutorials for the games everyone is playing right now.

Built with [Astro](https://astro.build), styled as a bold gaming magazine, and made to run free on **GitHub Pages**. The blog ships with 12 researched guides across 6 trending games, original cover illustrations, game hubs, search, filters, RSS, a sitemap and a weekly AI-agent refresh that writes one new guide every Monday.

## What is in the box

- **Home page** — cover story, live "Hot List" ordered by Steam momentum, fresh guides, game hubs and a countdown to the next weekly drop.
- **12 seeded guides** — Path of Exile 2, ALL PASSENGERS BUCKLE UP, ROB RUN, Bongo Cat, Slay the Spire 2 and Crab Game. Each guide has a cheat sheet, quick tips, factual sections, a pro tip and related reads.
- **Article pages** — reading progress bar, sticky table of contents, quick-tip card, copy-link button, article JSON-LD and breadcrumb schema.
- **Guide archive** — client-side search and filters for game, category and difficulty, plus deep links like `/guides/?game=rob-run`.
- **Six game hubs** — one page per game with facts, Steam momentum and every guide for that game. New games get a hub automatically.
- **Site-wide search** — press `/` or click Search to find any guide from any page.
- **RSS feed, sitemap, robots.txt, 404 page** — all built as static files.
- **Original art** — four illustrated raster covers plus eight bespoke SVG covers. New weekly guides get an auto-generated SVG cover in the game's colors.
- **Accessible and responsive** — keyboard-friendly menus, visible focus states, reduced-motion support and layouts for phones, tablets and desktops.

## Tech stack

- Astro 7 (static output, content collections)
- Vanilla CSS and small inline scripts (no UI framework)
- Self-hosted variable fonts: Bricolage Grotesque, DM Sans, JetBrains Mono
- `@astrojs/rss` and `@astrojs/sitemap`
- Node.js 24 (GitHub Actions runtime)
- GitHub Pages + GitHub Actions

## Run it locally

```bash
npm install
npm run dev       # http://localhost:3000
npm run build     # static output in dist/
npm run preview   # preview the production build
```

The site uses `/` as its base path locally. In GitHub Actions, `SITE_URL` and `BASE_PATH` are filled from the Pages configuration step, so project sites such as `https://user.github.io/repo-name/` work without hard-coded URLs.

## Deploy to GitHub Pages

1. Create a public repository (for example `respawn-weekly`) and push this project to the `main` branch.
2. In the repository, open **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
3. The **Deploy to GitHub Pages** workflow runs on every push to `main`. The weekly workflow can also enable Pages on its first run.
4. Your site appears at `https://<user>.github.io/<repo-name>/`.

Do not commit a rendered `dist/` folder. GitHub Actions builds and deploys it for you.

## The weekly AI desk

`.github/workflows/weekly-refresh.yml` runs **every Monday at 08:00 UTC** (and can be started by hand from the Actions tab). It runs `scripts/refresh.mjs`, which uses three small AI agents:

1. **Scout** reads the live Steam most-played chart and store details, compares them with existing coverage and chooses one game plus an angle that has not been covered yet. New games become new hubs automatically.
2. **Writer** drafts a 500–650 word guide body as clean markdown, using only the supplied facts, the store description and safe genre advice. It writes 4–5 sections with `##` headings, a short bulleted list and a closing pro tip.
3. **Editor** checks the draft for filler, repetition and invented specifics. It writes the title, excerpt, quick tips, tags and cover alt text, and returns up to eight exact text replacements.

The script then validates everything, generates an SVG cover, writes the markdown file, updates `src/data/games.json` and `src/data/steam.json`, builds the site and only then commits and deploys. If the build fails, nothing is pushed.

### Free AI provider options

- **Default — Pollinations (free, no key):** the workflow works with no repository secrets. The anonymous endpoint allows one request at a time with a short cooldown, so the script spaces requests about 46 seconds apart. The whole run takes about 2–3 minutes.
- **Optional — OpenRouter free models:** add a repository secret named `OPENROUTER_API_KEY` (from <https://openrouter.ai/keys>) and, optionally, a repository variable `OPENROUTER_MODEL` (default `openrouter/free`). The same three agents are used, with fewer pauses.
- GitHub Models was retired on July 30, 2026, so this project does not use it.

> The free tiers are best-effort. If a provider is rate-limited, the script waits and retries. For a guaranteed weekly run, use the optional OpenRouter key or start the workflow manually.

### Test the desk without publishing

```bash
npm run refresh -- --dry-run
```

This fetches live data, runs all three agents, validates the article and writes a preview to `/tmp/respawn-weekly-preview.md` without touching the repository.

Useful flags and environment variables:

| Name | Purpose |
| --- | --- |
| `--dry-run` | Run the full pipeline, write nothing to the repo |
| `--fast` | Skip the 46-second free-tier spacing (use with your own key) |
| `OPENROUTER_API_KEY` | Optional secret; switches the provider to OpenRouter |
| `OPENROUTER_MODEL` | Optional model ID for OpenRouter, default `openrouter/free` |
| `POLLINATIONS_MODEL` | Optional Pollinations model ID, default `openai` |

## Add or edit content by hand

Articles are markdown files in `src/content/articles/`. The filename becomes the URL slug. Front matter is validated in `src/content.config.ts`:

```yaml
---
title: "Guide title"
game: "rob-run"              # must match a slug in src/data/games.json
category: "Guide"            # Guide | Tutorial | Tips | Deep Dive
difficulty: "Beginner"       # Beginner | Intermediate | Advanced
readTime: 7
excerpt: "One or two sentences for cards and search."
cover: "/images/covers/rob-run-beginner.svg"
coverAlt: "Description of the cover image."
author: "Respawn Weekly Staff"
publishedAt: 2026-12-23
updatedAt: 2026-12-27
featured: false
editorsPick: false
tags: ["Beginner", "First wipe"]
quickTips:
  - "First quick tip."
  - "Second quick tip."
---
```

- **Game metadata** lives in `src/data/games.json` (name, colors, sigil, facts, Steam snapshot).
- **Covers** live in `public/images/covers/`.
- **Home page order** is driven by `publishedAt`; the cover story uses the post with `featured: true`.
- **Archive filters** read the article front matter and games list automatically.

Set `featured: true` on exactly one article to control the home page cover story.

## Project structure

```
.github/workflows/
  deploy.yml              Build and deploy on every push to main
  weekly-refresh.yml      Monday cron: run agents, build, commit, deploy
public/
  favicon.svg
  images/covers/          Four raster covers and eight SVG covers
scripts/
  refresh.mjs             Scout → Writer → Editor pipeline
src/
  components/             Header, Footer, ArticleCard, Cover, GameSigil, Logo, Ticker
  content/articles/       12 markdown guides
  content.config.ts       Content collection schema
  data/games.json         Game hubs and Steam snapshot
  data/steam.json         Weekly chart snapshot written by the refresh
  layouts/BaseLayout.astro
  lib/site.ts             URL, date and game helpers
  pages/                  Home, guides, games, about, 404, RSS, robots
  styles/global.css       Design system and article typography
```

## Editorial notes

- Player counts are a dated Steam snapshot and move every hour. Every page that shows counts labels the snapshot date.
- Demo and Early Access mechanics can change. Guides say so where it matters.
- Game names and trademarks belong to their owners. Respawn Weekly is an independent fan publication and is not affiliated with any developer or publisher.
- Content is written for readers, not for search engine quotas. No article carries an "AI-generated" label or badge.
