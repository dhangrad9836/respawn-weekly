#!/usr/bin/env node
/**
 * Respawn Weekly — weekly desk
 * ----------------------------------------------------------------------------
 * Three small agents write one new guide every week:
 *   1. SCOUT  reads live Steam charts and picks a game + angle.
 *   2. WRITER drafts the guide body as clean markdown.
 *   3. EDITOR checks it and writes the metadata + small fixes.
 *
 * No API key is required: the default provider is Pollinations' free,
 * anonymous text endpoint. If OPENROUTER_API_KEY is set, the script uses
 * OpenRouter instead (e.g. OPENROUTER_MODEL=openrouter/free).
 *
 * Usage:
 *   node scripts/refresh.mjs             write new article, cover and data
 *   node scripts/refresh.mjs --dry-run   do everything, write nothing to the repo
 *   node scripts/refresh.mjs --fast      skip the 46s free-tier spacing (testing)
 *
 * Default Pollinations model: "openai" (override with POLLINATIONS_MODEL).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTICLES_DIR = path.join(ROOT, 'src', 'content', 'articles');
const COVERS_DIR = path.join(ROOT, 'public', 'images', 'covers');
const GAMES_FILE = path.join(ROOT, 'src', 'data', 'games.json');
const STEAM_FILE = path.join(ROOT, 'src', 'data', 'steam.json');

const FLAGS = new Set(process.argv.slice(2));
const DRY_RUN = FLAGS.has('--dry-run');
const FAST = FLAGS.has('--fast') || process.env.REFRESH_FAST === '1';
const MIN_GAP_MS = FAST ? 0 : Number(process.env.REFRESH_GAP_MS || 46000);
const ANCHOR_MONDAY = Date.UTC(2026, 11, 21); // Week 1: week of Dec 21, 2026.

const CATEGORIES = ['Guide', 'Tutorial', 'Tips', 'Deep Dive'];
const DIFFICULTIES = ['Beginner', 'Intermediate', 'Advanced'];
const PROVIDER = process.env.OPENROUTER_API_KEY?.trim()
  ? 'openrouter'
  : 'pollinations';

const PALETTES = [
  { accent: '#D7FF3F', accent2: '#FF6B3D', ink: '#10150D', sigil: 'gem' },
  { accent: '#65D4FF', accent2: '#FFC44D', ink: '#0B1B28', sigil: 'plane' },
  { accent: '#FF5C45', accent2: '#FFD23F', ink: '#1B0F12', sigil: 'mask' },
  { accent: '#FF9EC4', accent2: '#FFE066', ink: '#2A1722', sigil: 'cat' },
  { accent: '#B596FF', accent2: '#4EE0B8', ink: '#151028', sigil: 'cards' },
  { accent: '#FF5C7A', accent2: '#71F5C6', ink: '#16121E', sigil: 'crab' },
];

const BANNED_PATTERNS = [
  /\bas an ai\b/i,
  /\bai[- ]generated\b/i,
  /\bwritten by (an? )?ai\b/i,
  /\blanguage model\b/i,
  /\bchatgpt\b/i,
  /\blorem ipsum\b/i,
  /\bi (cannot|can't) (write|help)\b/i,
];

const log = (...args) => console.log(new Date().toISOString().slice(11, 19), '[weekly-desk]', ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* -------------------------------------------------------------------------- */
/* Dates, text and slugs                                                      */
/* -------------------------------------------------------------------------- */

function ymd(date) {
  return date.toISOString().slice(0, 10);
}

function mondayOfWeekUTC(date) {
  const result = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = result.getUTCDay();
  result.setUTCDate(result.getUTCDate() - ((day + 6) % 7));
  return result;
}

function longDate(date) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function compactNumber(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}

function cleanText(value, maxLength = 10000) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function stripHtml(value) {
  return cleanText(
    String(value ?? '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>'),
  );
}

function slugify(value, maxLength = 68) {
  let slug = String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length > maxLength) {
    slug = slug.slice(0, maxLength);
    const cut = slug.lastIndexOf('-');
    if (cut > 20) slug = slug.slice(0, cut);
  }
  return slug.replace(/-+$/g, '') || 'guide';
}

function truncateWords(value, maxLength) {
  const text = cleanText(value, maxLength + 300);
  if (text.length <= maxLength) return text;
  let cut = text.slice(0, maxLength - 1);
  const space = cut.lastIndexOf(' ');
  if (space > maxLength * 0.5) cut = cut.slice(0, space);
  return cut.replace(/[\s,;:\-–—]+$/, '') + '…';
}

function shortGameName(name) {
  let clean = cleanText(name, 80)
    .replace(/[®™©]/g, '')
    .replace(/^Tom Clancy's\s+/i, '')
    .replace(/\s*(Demo|Playtest|Beta)$/i, '')
    .trim();
  const beforeColon = clean.split(':')[0].trim();
  if (beforeColon.length >= 3 && beforeColon.length <= 16) clean = beforeColon;
  if (clean.length <= 18) return clean;
  const words = clean.split(' ').filter(Boolean);
  let short = '';
  for (const word of words) {
    if ((short + ' ' + word).trim().length > 20) break;
    short = (short + ' ' + word).trim();
    if (short.length >= 12) break;
  }
  return short || clean.slice(0, 18).trim();
}

function countWords(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#>*_`~|[\]()!-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function titleCaseTag(value) {
  return cleanText(value, 24)
    .replace(/^#/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
}

/* -------------------------------------------------------------------------- */
/* Model providers                                                            */
/* -------------------------------------------------------------------------- */

let lastPollinationsAt = 0;

function messageText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string' && content.trim()) return content;
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
    if (joined.trim()) return joined;
  }
  if (typeof data === 'string' && data.trim()) return data;
  throw new Error('The model returned an empty reply');
}

async function callOpenRouter(messages, { maxTokens, temperature }) {
  const key = process.env.OPENROUTER_API_KEY.trim();
  const model = process.env.OPENROUTER_MODEL?.trim() || 'openrouter/free';
  let lastError;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': process.env.SITE_URL || 'https://github.com',
          'X-Title': 'Respawn Weekly',
        },
        body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
        signal: AbortSignal.timeout(120000),
      });
      if (res.ok) return messageText(await res.json());
      const detail = (await res.text()).slice(0, 300);
      lastError = new Error(`OpenRouter ${res.status}: ${detail}`);
      if ([402, 429, 500, 502, 503, 504].includes(res.status) && attempt < 3) {
        const retryAfter = Number(res.headers.get('retry-after')) || 12 * attempt;
        const wait = Math.min(60000, Math.max(3000, retryAfter * 1000));
        log(`OpenRouter ${res.status}; waiting ${Math.ceil(wait / 1000)}s`);
        await sleep(wait);
        continue;
      }
      throw lastError;
    } catch (error) {
      lastError = error;
      if (attempt >= 3) break;
      await sleep(4000 * attempt);
    }
  }
  throw lastError ?? new Error('OpenRouter request failed');
}

async function callPollinations(messages, { maxTokens, temperature }) {
  const model = process.env.POLLINATIONS_MODEL?.trim() || 'openai';
  let lastError;

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const gap = MIN_GAP_MS - (Date.now() - lastPollinationsAt);
    if (gap > 0) {
      log(`Free-tier spacing: waiting ${Math.ceil(gap / 1000)}s`);
      await sleep(gap);
    }

    lastPollinationsAt = Date.now();
    try {
      const res = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
        signal: AbortSignal.timeout(150000),
      });

      if (res.ok) {
        return messageText(await res.json());
      }

      const detail = (await res.text()).slice(0, 300);
      lastError = new Error(`Pollinations ${res.status}: ${detail}`);

      if ([402, 429, 500, 502, 503, 504].includes(res.status) && attempt < 4) {
        const header = Number(res.headers.get('retry-after'));
        const wait = Math.min(95000, Math.max(12000, (Number.isFinite(header) && header > 0 ? header : 20) * 1000));
        log(`Pollinations ${res.status}; waiting ${Math.ceil(wait / 1000)}s before retry ${attempt + 1}/4`);
        await sleep(wait);
        lastPollinationsAt = Date.now();
        continue;
      }
      throw lastError;
    } catch (error) {
      lastError = error;
      if (attempt >= 4) break;
      const wait = Math.min(60000, 10000 * attempt);
      log(`Pollinations request error (${error.message}); waiting ${Math.ceil(wait / 1000)}s`);
      await sleep(wait);
      lastPollinationsAt = Date.now();
    }
  }

  throw lastError ?? new Error('Pollinations request failed');
}

async function callLLM(messages, { maxTokens = 1500, temperature = 0.65 } = {}) {
  const totalChars = messages.reduce((sum, message) => sum + String(message.content).length, 0);
  if (PROVIDER === 'pollinations' && totalChars > 15500) {
    throw new Error(`Prompt is ${totalChars} characters; the free endpoint allows about 16,000`);
  }
  return PROVIDER === 'openrouter'
    ? callOpenRouter(messages, { maxTokens, temperature })
    : callPollinations(messages, { maxTokens, temperature });
}

function parseJsonLoose(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('No JSON in the model reply');
  let text = raw.trim().replace(/^\uFEFF/, '');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('No JSON object found in the model reply');
  text = text.slice(start, end + 1);

  const candidates = [text, text.replace(/,\s*([}\]])/g, '$1')];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next, slightly cleaned candidate.
    }
  }
  throw new Error('The model reply was not valid JSON');
}

async function askJson({ label, system, user, validate, maxAttempts = 2, maxTokens = 1500, temperature = 0.65 }) {
  const base = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  let conversation = base;
  let lastRaw = '';
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const raw = await callLLM(conversation, { maxTokens, temperature });
      lastRaw = raw;
      const parsed = parseJsonLoose(raw);
      const value = validate ? validate(parsed) : parsed;
      return value;
    } catch (error) {
      lastError = error;
      log(`${label} attempt ${attempt}/${maxAttempts} rejected: ${error.message}`);
      if (label === 'Writer') {
        await fs.writeFile(path.join(os.tmpdir(), 'respawn-weekly-last-writer-reply.txt'), String(lastRaw || ''), 'utf8').catch(() => {});
      }
      if (attempt < maxAttempts) {
        const lengthHint = /body|words|short|long|length/i.test(error.message)
          ? ' The body length was wrong: rewrite the FULL article with about 600 words in the body (roughly 4,000-4,400 characters). Add practical detail to each section so it is not thin.'
          : '';
        conversation = [
          ...base,
          { role: 'assistant', content: String(lastRaw || '(no reply)').slice(0, 5500) },
          {
            role: 'user',
            content: `Your previous reply was rejected: ${error.message}.${lengthHint}\nReply again with ONLY the corrected JSON object in the exact shape requested. No markdown fences, no commentary, no extra text.`,
          },
        ];
      }
    }
  }

  throw new Error(`${label} failed after ${maxAttempts} attempts: ${lastError?.message}`);
}

/* -------------------------------------------------------------------------- */
/* Steam data                                                                 */
/* -------------------------------------------------------------------------- */

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'User-Agent': 'RespawnWeeklyBot/1.0 (weekly Steam chart check)',
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return res.json();
}

async function fetchSteamCandidates(gamesData, posts) {
  const charts = await fetchJson('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/');
  const ranks = (charts?.response?.ranks ?? []).slice(0, 20);
  if (ranks.length === 0) throw new Error('Steam most-played chart returned no rows');

  const coverage = new Map();
  for (const post of posts) {
    coverage.set(post.game, (coverage.get(post.game) ?? 0) + 1);
  }

  const candidates = [];
  for (let i = 0; i < ranks.length; i += 5) {
    const chunk = ranks.slice(i, i + 5);
    const rows = await Promise.all(
      chunk.map(async (row) => {
        try {
          const details = await fetchJson(
            `https://store.steampowered.com/api/appdetails?appids=${row.appid}&cc=US&l=en`,
          );
          const data = details?.[String(row.appid)]?.data;
          if (!data || !data.name) return null;
          if (/wallpaper engine/i.test(data.name)) return null;
          const existing = gamesData.games.find((game) => game.steamAppId === row.appid);
          return {
            rank: row.rank,
            appid: row.appid,
            name: stripHtml(data.name),
            type: data.type || 'game',
            peak: row.peak_in_game ?? 0,
            isFree: Boolean(data.is_free),
            developer: cleanText((data.developers ?? []).join(', ') || 'Unknown developer', 80),
            releaseDate: cleanText(data.release_date?.date || '', 40),
            genres: (data.genres ?? []).map((g) => cleanText(g.description, 40)).filter(Boolean),
            platforms: [
              data.platforms?.windows ? 'PC' : null,
              data.platforms?.mac ? 'macOS' : null,
              data.platforms?.linux ? 'Linux' : null,
            ].filter(Boolean),
            shortDescription: stripHtml(data.short_description || '').slice(0, 420),
            existingSlug: existing?.slug ?? null,
            coverageCount: existing ? coverage.get(existing.slug) ?? 0 : 0,
            existingTitles: existing
              ? posts.filter((post) => post.game === existing.slug).map((post) => post.title)
              : [],
          };
        } catch (error) {
          log(`Steam appdetails ${row.appid} skipped: ${error.message}`);
          return null;
        }
      }),
    );
    candidates.push(...rows.filter(Boolean));
  }

  if (candidates.length === 0) throw new Error('Could not load details for any Steam chart entry');
  return candidates;
}

/* -------------------------------------------------------------------------- */
/* Agent 1 — Trend Scout                                                      */
/* -------------------------------------------------------------------------- */

function buildScoutMessages(candidates) {
  let lines = candidates.map((c) => {
    const coverage = c.existingSlug
      ? `${c.coverageCount} guide(s): ${c.existingTitles.map((t) => `"${t}"`).join('; ') || 'none'}`
      : '0 guides (new game for us)';
    return `#${c.rank} appid=${c.appid} | ${c.name} (${c.type === 'demo' ? 'demo' : 'game'}) | weekly peak ${compactNumber(c.peak)} | ${c.isFree ? 'free' : 'paid'} | ${c.developer} | ${c.genres.join(', ') || 'genre unknown'} | coverage: ${coverage} | store text: ${c.shortDescription}`;
  });

  const buildUser = () => `Steam most-played chart candidates for this week's drop:

${lines.join('\n')}

Pick exactly ONE candidate and one specific article angle.

Rules:
- The goal is a guide players will actually use: practical, concrete and accurate from the first paragraph.
- Prefer a game with 0 guides when its store text and genre give enough real substance for a useful first-steps or tips guide. If the store text is too thin to support accurate advice, choose a covered game where you can offer a clearly different angle from its existing titles. Do not repeat an existing title's topic.
- You may only rely on: the store text above, the game's genre and platform, and general, widely known conventions of that genre. Never invent character names, item names, maps, modes, prices, patch numbers, dates, stats or features.
- Skip non-game software. Pick a video game.
- The suggested title must include the game name, be specific and compelling (not clickbait), and be at most 100 characters. Avoid the words "Ultimate", "Epic" and "Game-Changer".
- "mustCover" items must be safe, useful topics that follow from the store text or genre, not invented facts. "avoid" lists pitfalls for the writer.

Return JSON only, in this exact shape:
{
  "appid": 123,
  "title": "Game Name: specific guide title",
  "angle": "One or two sentences describing the article's focus and promise.",
  "category": "Guide" | "Tutorial" | "Tips" | "Deep Dive",
  "difficulty": "Beginner" | "Intermediate" | "Advanced",
  "audience": "Who this is for, in one short sentence.",
  "mustCover": ["topic 1", "topic 2", "topic 3"],
  "avoid": ["pitfall 1", "pitfall 2"]
}`;

  // Keep the prompt comfortably below the free-tier character limit.
  let user = buildUser();
  while (user.length > 12200 && lines.length > 10) {
    lines = lines.slice(0, -1);
    user = buildUser();
  }

  return {
    system:
      'You are the Trend Scout for Respawn Weekly, an independent video game guide site. You read live Steam charts carefully, pick one game worth covering and brief a writer. You are honest about uncertainty: you never invent game mechanics, names or numbers. You return strict JSON only.',
    user,
  };
}

function validateScout(data, candidates) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Reply must be a JSON object');
  const appid = Number(data.appid);
  const candidate = candidates.find((c) => c.appid === appid);
  if (!candidate) throw new Error(`appid ${data.appid} is not one of the listed candidates`);

  const title = cleanText(data.title, 130).replace(/^["'“”]+|["'“”]+$/g, '');
  if (title.length < 12 || title.length > 110) throw new Error('title must be 12-110 characters');

  const angle = cleanText(data.angle, 500);
  if (angle.length < 25) throw new Error('angle must be at least 25 characters');

  const category = CATEGORIES.includes(data.category) ? data.category : 'Tips';
  const difficulty = DIFFICULTIES.includes(data.difficulty) ? data.difficulty : 'Beginner';
  const audience = cleanText(data.audience, 240) || 'Players who want to improve faster.';
  const cleanList = (value, max) =>
    (Array.isArray(value) ? value : [])
      .map((item) => cleanText(item, 180))
      .filter((item) => item.length > 4)
      .slice(0, max);
  const mustCover = cleanList(data.mustCover, 5);
  const avoid = cleanList(data.avoid, 5);
  if (mustCover.length < 2) throw new Error('mustCover needs at least two concrete, safe topics');

  return { candidate, appid, title, angle, category, difficulty, audience, mustCover, avoid };
}

/* -------------------------------------------------------------------------- */
/* Agent 2 — Writer                                                           */
/* -------------------------------------------------------------------------- */

function buildWriterMessages(brief, ctx) {
  const c = brief.candidate;
  const existing = ctx.existingTitles.length
    ? ctx.existingTitles.map((t) => `- ${t}`).join('\n')
    : '- None yet. This is the first guide for this game.';
  const typeNote =
    c.type === 'demo' || /\b(demo|beta|early access|playtest)\b/i.test(c.name)
      ? ' The game is a demo, beta or Early Access build: add one short honest sentence that details may change after updates.'
      : '';

  const system =
    'You are a senior game guide writer for Respawn Weekly. You write tight, practical, plain-English guides that help players improve. Accuracy matters more than volume: use only the supplied facts, the store description and well-established conventions of the genre. Never invent specific names, numbers, prices, dates, patches or statistics. Never say you are an AI, never mention AI, and never write disclaimers. Return only the requested markdown body: no JSON, no code fences, no title and no commentary about the task.';

  const user = `Write this week's guide body for Respawn Weekly as clean markdown. Do not wrap it in JSON and do not use code fences.

GAME
Name: ${c.name}
Developer: ${c.developer}
Genre: ${c.genres.join(', ') || 'Unknown'}
Release: ${c.releaseDate || 'Out now'}
Price: ${c.isFree ? 'Free to play' : 'Paid'}
Store description: ${c.shortDescription || 'No description available.'}

BRIEF FROM THE SCOUT
Title: ${brief.title}
Angle: ${brief.angle}
Category: ${brief.category}
Difficulty: ${brief.difficulty}
Audience: ${brief.audience}
Must cover: ${brief.mustCover.join('; ')}
Avoid: ${brief.avoid.join('; ') || 'generic filler and unsupported specifics'}

EXISTING GUIDES FOR THIS GAME (do not duplicate their angle or title)
${existing}

FORMAT (must follow exactly)
- 550-650 words in the body. Count your words before you finish. Write an opening paragraph, then 4 or 5 sections, then a closing blockquote.
- Start each section with a markdown H2 heading written as two hash characters, a space and the heading on its own line, for example: "## Pick a safe drop spot". Use the must-cover topics as section headings. Never use bold text as a heading. Do not start with a "#" title.
- Include at least one short bulleted list. No tables, code blocks, HTML or links.
- End with exactly one blockquote: "> **Pro tip:** ...".
- Use only the facts above, the store description and safe, widely known conventions of the genre. If a specific name, number, price, date, mode, map or item is not in the facts, describe the decision or habit instead of inventing details.${typeNote}
- Do not claim you played or tested the game. No filler about gaming being popular. Do not use the words "delve", "tapestry", "testament" or "game-changer". Never mention AI, writers or this brief.

Return ONLY the markdown body, starting with the opening paragraph (no title, no commentary).`;

  return { system, user };
}

function normalizeBody(raw) {
  let body = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  body = body.replace(/^```(?:markdown|md)?\s*\n?/i, '').replace(/\n?```$/i, '').trim();
  body = body.replace(/^#\s+[^\n]+\n+/, ''); // Drop an accidental H1 title.
  // Accept headings written without a space after the hashes, or bold-only lines.
  body = body.replace(/^(#{2,4})([^#\s][^\n]*)$/gm, '$1 $2');
  body = body.replace(/^\*\*([^*\n]{3,70})\*\*:?\n(?!\n)/gm, '## $1\n\n');
  body = body.replace(/\n{3,}/g, '\n\n');
  body = body.replace(/\n(#{2,3} )/g, '\n\n$1');
  body = body.replace(/^(#{2,3} [^\n]+)\n(?!\n)/gm, '$1\n\n');
  body = body.replace(/\n{3,}/g, '\n\n');
  return body.trim();
}

function ensureNoBanned(text) {
  for (const pattern of BANNED_PATTERNS) {
    if (pattern.test(text)) throw new Error(`text contains a banned phrase (${pattern})`);
  }
}

function sanitizeTips(value) {
  const tips = (Array.isArray(value) ? value : [])
    .map((tip) => cleanText(tip, 170).replace(/^[-*•\d.\s]+/, ''))
    .filter((tip) => tip.length >= 12);
  const unique = [...new Set(tips)];
  return unique.slice(0, 5);
}

function sectionCount(body) {
  return (body.match(/^##\s+\S.+$/gm) ?? []).length;
}

function unwrapBodyText(raw) {
  let text = String(raw ?? '').trim();
  const fenced = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
  if (fenced) text = fenced[1].trim();

  // If a model still replies with a JSON wrapper, take its body field.
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.body === 'string') text = parsed.body;
    } catch {
      // Keep the raw text and let the validator judge it.
    }
  }

  // Remove a short conversational preamble before the first heading, if any.
  if (!/^[A-Za-z0-9"'*>#-]/.test(text)) text = text.replace(/^[^A-Za-z0-9"'*>#-]+/, '');
  return text;
}

function validateBody(raw, ctx) {
  const body = normalizeBody(unwrapBodyText(raw));
  const length = body.length;
  const words = countWords(body);
  if (length < 1400 || length > 9500) throw new Error(`body length ${length} chars is outside the 1400-9500 range`);
  if (words < 320 || words > 850) throw new Error(`body has ${words} words; expected about 550-650`);

  const sections = sectionCount(body);
  if (sections < 3) throw new Error(`body has ${sections} "##" sections; need at least 3`);
  if (sections > 9) throw new Error(`body has too many "##" sections (${sections})`);

  // Reject raw JSON that slipped through without a usable body.
  if (body.startsWith('{') || body.includes('"quickTips"')) throw new Error('reply looked like JSON, not markdown');
  ensureNoBanned(body);
  return body;
}

async function askMarkdown({ label, system, user, validate, maxAttempts = 2, maxTokens = 1600, temperature = 0.68 }) {
  const base = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  let conversation = base;
  let lastRaw = '';
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const raw = await callLLM(conversation, { maxTokens, temperature });
      lastRaw = raw;
      return validate ? validate(raw) : raw;
    } catch (error) {
      lastError = error;
      log(`${label} attempt ${attempt}/${maxAttempts} rejected: ${error.message}`);
      await fs
        .writeFile(path.join(os.tmpdir(), 'respawn-weekly-last-writer-reply.txt'), String(lastRaw || ''), 'utf8')
        .catch(() => {});
      if (attempt < maxAttempts) {
        const lengthHint = /words|short|long|length|section/i.test(error.message)
          ? ' The draft was rejected for length or structure. Rewrite the FULL body with about 600 words and 4 or 5 sections, each starting with a line like "## Section heading".'
          : '';
        conversation = [
          ...base,
          { role: 'assistant', content: String(lastRaw || '(no draft)').slice(0, 6000) },
          {
            role: 'user',
            content: `Your previous draft was rejected: ${error.message}.${lengthHint}\nReply again with ONLY the corrected markdown body. No code fences, no title, no commentary.`,
          },
        ];
      }
    }
  }

  throw new Error(`${label} failed after ${maxAttempts} attempts: ${lastError?.message}`);
}

function normalizeTitle(rawTitle, game, maxLength = 112) {
  let title = cleanText(rawTitle, 170)
    .replace(/^["'“”*]+|["'“”*]+$/g, '')
    .replace(/^#+\s*/, '')
    .replace(/^["'“”*]+|["'“”*]+$/g, '')
    .trim();
  if (title.length < 12) return null;

  const lower = title.toLowerCase();
  if (!lower.includes(game.name.toLowerCase()) && !lower.includes(game.shortName.toLowerCase())) {
    title = `${game.name}: ${title}`;
  }
  if (title.length > maxLength) {
    let cut = title.slice(0, maxLength - 2);
    const space = cut.lastIndexOf(' ');
    if (space > 30) cut = cut.slice(0, space);
    title = cut.replace(/[\s:;,\-–—]+$/, '').trim();
  }
  return title.length >= 12 && title.length <= maxLength ? title : null;
}

function fallbackExcerpt(brief, game) {
  let text = cleanText(brief.angle, 300);
  if (text.length < 70) {
    text = `${text} A practical ${brief.category.toLowerCase()} for ${game.name} players who want to improve faster.`;
  }
  if (text.length > 235) {
    let cut = text.slice(0, 232);
    const space = cut.lastIndexOf(' ');
    if (space > 120) cut = cut.slice(0, space);
    text = cut.replace(/[,:;\-–\s]+$/, '') + '…';
  }
  if (text.length < 70) text = `${text} Practical tips for new players.`.trim();
  return text.slice(0, 240);
}

function fallbackMetadata(ctx, body) {
  const brief = ctx.brief;
  const game = ctx.game;

  let title = normalizeTitle(brief.title, game, 110) || normalizeTitle(`${game.name}: Weekly tips for sharper play`, game, 110);
  if (!title) title = cleanText(`${game.name}: Weekly tips`, 110);
  if (ctx.existingTitles.some((existing) => existing.toLowerCase() === title.toLowerCase())) {
    title = normalizeTitle(`${game.name}: ${brief.category} for this week`, game, 110) || title;
  }

  const excerpt = fallbackExcerpt(brief, game);

  const bullets = body
    .split('\n')
    .map((line) => line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/)?.[1])
    .filter(Boolean);
  let tips = sanitizeTips(bullets);
  if (tips.length < 4) {
    const extras = brief.mustCover.map((item) => {
      const lower = String(item).replace(/^[A-Z]/, (char) => char.toLowerCase());
      return `Focus on ${lower}, and practise it in your next session.`;
    });
    tips = sanitizeTips([...tips, ...extras]);
  }
  if (tips.length < 4) {
    tips = sanitizeTips([
      ...tips,
      `Keep your first sessions in ${game.name} simple and repeat the basics until they feel automatic.`,
      'After each session, note one mistake and make it your only focus next time.',
      'Watch your own replays or recordings and look for one habit to improve.',
    ]);
  }

  const rawTags = [
    brief.category,
    brief.difficulty,
    ...brief.mustCover.slice(0, 2).map((item) => String(item).split(/[:;,–—]/)[0]),
  ]
    .map(titleCaseTag)
    .filter((tag) => tag.length >= 2);
  let tags = [...new Set(rawTags)].slice(0, 4);
  if (tags.length < 2) tags = ['Tips', 'Beginner'];

  const topic = cleanText(String(brief.mustCover[0] || brief.category).toLowerCase(), 80);
  const coverAlt = `Editorial illustration for a ${game.name} guide on ${topic}.`;

  return { ...brief, title, excerpt, quickTips: tips.slice(0, 4), tags, coverAlt, body };
}

function validateWriter(data, ctx) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Reply must be a JSON object');

  const title = normalizeTitle(data.title, ctx.game, 112);
  if (!title) throw new Error('title is missing or too long (max 112 characters including the game name)');
  if (ctx.existingTitles.some((existing) => existing.toLowerCase() === title.toLowerCase())) {
    throw new Error('title duplicates an existing guide');
  }

  const excerpt = cleanText(data.excerpt, 300).replace(/^["'“”]+|["'“”]+$/g, '');
  if (excerpt.length < 70 || excerpt.length > 240) throw new Error('excerpt must be 70-240 characters');

  const quickTips = sanitizeTips(data.quickTips);
  if (quickTips.length < 3) throw new Error('quickTips needs at least 3 useful tips');

  let body = validateBody(data.body, ctx);
  // Every guide ends with one pro-tip blockquote, even if an edit dropped it.
  if (!/^>\s+\S/m.test(body)) body = `${body}\n\n> **Pro tip:** ${quickTips[0]}`;

  let tags = (Array.isArray(data.tags) ? data.tags : []).map(titleCaseTag).filter((tag) => tag.length >= 2);
  tags = [...new Set(tags)].slice(0, 4);
  if (tags.length < 2) throw new Error('tags needs at least 2 topic tags');

  let coverAlt = cleanText(data.coverAlt, 220).replace(/^["'“”]+|["'“”]+$/g, '');
  if (coverAlt.length < 12) coverAlt = `Editorial illustration for a ${ctx.game.name} guide.`;

  ensureNoBanned([title, excerpt, body, quickTips.join(' '), tags.join(' ')].join('\n'));

  return { title, excerpt, quickTips, tags, coverAlt, body };
}

/* -------------------------------------------------------------------------- */
/* Agent 3 — Editor                                                           */
/* -------------------------------------------------------------------------- */

function buildEditorMessages(draft, brief, ctx) {
  const c = brief.candidate;
  const existing = ctx.existingTitles.length
    ? ctx.existingTitles.map((t) => `- ${t}`).join('\n')
    : '- None yet.';
  const system =
    'You are the copy editor for Respawn Weekly. You review a guide for clarity, accuracy, repetition, filler and style, and you write its final metadata. You never add new facts, names, numbers, prices or claims. You remove hype, tighten loose sentences and protect the reader from invented details. You never mention AI in the guide. You return strict JSON only.';

  const user = `Review this draft guide body and write its final metadata for Respawn Weekly.

GAME FACTS (the only facts allowed)
Name: ${c.name}
Genre: ${c.genres.join(', ') || 'Unknown'}
Price: ${c.isFree ? 'Free to play' : 'Paid'}
Store description: ${c.shortDescription || 'No description available.'}
Brief: ${JSON.stringify({
    title: brief.title,
    angle: brief.angle,
    audience: brief.audience,
    mustCover: brief.mustCover,
    avoid: brief.avoid,
  })}
Existing titles for this game (do not reuse):
${existing}

DRAFT BODY (markdown)
${draft.body}

TASKS
- Check that every section gives practical advice the reader can use. Cut filler and tighten loose sentences.
- Find any specific name, number, price, date or feature that is not in the supplied facts and looks invented. Replace it with safer advice or remove it, using the replacements list.
- Keep the body about 500-650 words and keep its "##" headings. Do not add new sections, HTML, links or code blocks. Do not add new facts.
- Write the metadata:
  - title: includes the game name, at most 100 characters, specific and compelling, not clickbait.
  - excerpt: 110-190 characters, tells the reader exactly what they will get.
  - quickTips: exactly 4 tight, useful tips, each under 150 characters.
  - tags: 3 or 4 short Title Case topic tags, not the game name.
  - coverAlt: one sentence describing a text-free conceptual illustration for the guide.
- Never mention AI, writers or prompts. Do not use the words "delve", "tapestry", "testament" or "game-changer".

RETURN ONLY THIS JSON SHAPE:
{
  "approved": true,
  "notes": "One short sentence on what you changed, or why it is ready.",
  "title": "...",
  "excerpt": "...",
  "quickTips": ["...", "...", "...", "..."],
  "tags": ["...", "...", "..."],
  "coverAlt": "...",
  "replacements": [
    { "find": "exact short passage copied from the draft body", "replace": "safer or tighter replacement" }
  ]
}
Use at most 8 replacements. Every "find" must be an exact substring of the draft body. Use an empty replacements array if no edits are needed.`;

  return { system, user };
}

function validateEditor(data, ctx, draft) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Reply must be a JSON object');

  let title = draft.title;
  if (typeof data.title === 'string') {
    const proposed = normalizeTitle(data.title, ctx.game, 106);
    if (proposed && !ctx.existingTitles.some((existing) => existing.toLowerCase() === proposed.toLowerCase())) {
      title = proposed;
    }
  }

  let excerpt = draft.excerpt;
  if (typeof data.excerpt === 'string') {
    const proposed = cleanText(data.excerpt, 300).replace(/^["'“”]+|["'“”]+$/g, '');
    if (proposed.length >= 70 && proposed.length <= 235) excerpt = proposed;
  }

  let quickTips = draft.quickTips;
  if (Array.isArray(data.quickTips)) {
    const proposed = sanitizeTips(data.quickTips);
    if (proposed.length >= 3) quickTips = proposed.slice(0, 4);
  }

  let tags = draft.tags;
  if (Array.isArray(data.tags)) {
    const proposed = [...new Set(data.tags.map(titleCaseTag).filter((tag) => tag.length >= 2))].slice(0, 4);
    if (proposed.length >= 2) tags = proposed;
  }

  let coverAlt = draft.coverAlt;
  if (typeof data.coverAlt === 'string') {
    const proposed = cleanText(data.coverAlt, 220).replace(/^["'“”]+|["'“”]+$/g, '');
    if (proposed.length >= 12) coverAlt = proposed;
  }

  const replacements = (Array.isArray(data.replacements) ? data.replacements : [])
    .filter(
      (item) =>
        item &&
        typeof item.find === 'string' &&
        typeof item.replace === 'string' &&
        item.find.length >= 8 &&
        item.find.length <= 600 &&
        item.replace.length <= 650 &&
        item.find !== item.replace,
    )
    .slice(0, 8);

  return {
    approved: data.approved !== false,
    notes: cleanText(data.notes, 240),
    title,
    excerpt,
    quickTips,
    tags,
    coverAlt,
    replacements,
  };
}

function applyEditor(draft, edit, ctx) {
  let body = draft.body;
  let changed = 0;
  for (const replacement of edit.replacements) {
    if (!body.includes(replacement.find)) continue;
    const next = body.split(replacement.find).join(replacement.replace);
    if (next.length >= 1400 && next.length <= 9500) {
      try {
        body = validateBody(next, ctx);
        changed += 1;
      } catch (error) {
        log(`Editor replacement skipped: ${error.message}`);
      }
    }
  }

  const merged = {
    ...draft,
    title: edit.title,
    excerpt: edit.excerpt,
    quickTips: edit.quickTips,
    tags: edit.tags,
    coverAlt: edit.coverAlt,
    body,
  };

  try {
    const validated = validateWriter(merged, ctx);
    return { article: validated, changed };
  } catch (error) {
    log(`Editor changes failed validation (${error.message}); keeping the writer draft`);
    return { article: draft, changed: 0 };
  }
}

/* -------------------------------------------------------------------------- */
/* Game records + cover art                                                   */
/* -------------------------------------------------------------------------- */

function buildNewGame(candidate, existingGames, now) {
  const cleanName = cleanText(candidate.name.replace(/\s*(Demo|Playtest)$/i, ''), 80) || candidate.name;
  const baseSlug = slugify(cleanName, 44);
  let slug = baseSlug;
  let suffix = 2;
  while (existingGames.some((game) => game.slug === slug)) {
    slug = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  const hash = [...cleanName].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const palette = PALETTES[hash % PALETTES.length];
  const descriptionCore = truncateWords(candidate.shortDescription, 220).replace(/[.!?…\s]+$/, '');
  const description = descriptionCore
    ? `${descriptionCore}. Here is how to get started.`
    : `A trending game on Steam. Here is how to get started.`;
  const genre = candidate.genres.slice(0, 2).join(' / ') || 'Trending game';
  const tier = Math.max(5, Math.ceil(candidate.rank / 5) * 5);

  return {
    slug,
    name: cleanName,
    shortName: shortGameName(cleanName),
    kicker: candidate.genres[0] || 'Chart climber',
    genre,
    developer: candidate.developer,
    platforms: candidate.platforms.join(' · ') || 'PC',
    price: candidate.isFree ? 'Free to play' : 'Paid',
    release: candidate.releaseDate ? `Out now · ${candidate.releaseDate}` : 'Out now',
    steamAppId: candidate.appid,
    steamUrl: `https://store.steampowered.com/app/${candidate.appid}/`,
    accent: palette.accent,
    accent2: palette.accent2,
    ink: palette.ink,
    sigil: palette.sigil,
    description,
    why: `Top ${tier} on Steam this week`,
    steam: {
      players: candidate.peak,
      playersLabel: compactNumber(candidate.peak),
      context: 'weekly peak',
      peak: candidate.peak,
      peakLabel: compactNumber(candidate.peak),
      trend: 'up',
      note: `#${candidate.rank} most played on Steam this week`,
    },
  };
}

function sigilMotif(sigil) {
  switch (sigil) {
    case 'gem':
      return '<path d="M0 -150 L150 -30 L0 170 L-150 -30 Z" fill="none" stroke="#0B0D10" stroke-width="22" stroke-linejoin="round"/><path d="M-150 -30 H150 M0 -150 L-62 -30 L0 170 L62 -30 L0 -150" fill="none" stroke="#0B0D10" stroke-width="18" stroke-linejoin="round"/>';
    case 'plane':
      return '<path d="M190 -10 H75 L-5 -150 H-55 L-25 -10 H-120 L-155 -70 H-190 L-160 0 L-190 70 H-155 L-120 10 H-25 L-55 150 H-5 L75 10 H190 Z" fill="#0B0D10"/>';
    case 'mask':
      return '<path d="M-150 -120 H150 V20 C150 130 80 190 0 190 C-80 190 -150 130 -150 20 Z" fill="#0B0D10"/><ellipse cx="-62" cy="10" rx="28" ry="42" fill="#FFFDF8"/><ellipse cx="62" cy="10" rx="28" ry="42" fill="#FFFDF8"/><path d="M-40 110 Q0 140 40 110" fill="none" stroke="#FFFDF8" stroke-width="18" stroke-linecap="round"/>';
    case 'cat':
      return '<path d="M-170 -40 L-190 -180 L-80 -110 Q0 -140 80 -110 L190 -180 L170 -40 Q200 20 180 90 Q140 180 0 180 Q-140 180 -180 90 Q-200 20 -170 -40 Z" fill="#0B0D10"/><circle cx="-66" cy="30" r="18" fill="#FFFDF8"/><circle cx="66" cy="30" r="18" fill="#FFFDF8"/><path d="M-34 96 Q0 128 34 96" fill="none" stroke="#FFFDF8" stroke-width="16" stroke-linecap="round"/>';
    case 'cards':
      return '<rect x="-150" y="-170" width="250" height="330" rx="34" transform="rotate(-12 -25 -5)" fill="none" stroke="#0B0D10" stroke-width="22"/><rect x="-75" y="-135" width="250" height="330" rx="34" transform="rotate(8 50 30)" fill="#0B0D10"/><path d="M85 -20 L112 45 L182 52 L128 98 L146 168 L85 132 L24 168 L42 98 L-12 52 L58 45 Z" fill="#FFFDF8" transform="rotate(8 50 30)"/>';
    case 'crab':
      return '<ellipse cx="0" cy="50" rx="170" ry="120" fill="#0B0D10"/><circle cx="-74" cy="-90" r="42" fill="#0B0D10"/><circle cx="74" cy="-90" r="42" fill="#0B0D10"/><path d="M-120 180 L-210 250 M120 180 L210 250 M-60 170 L-80 270 M60 170 L80 270" stroke="#0B0D10" stroke-width="28" stroke-linecap="round"/><path d="M-140 10 Q-260 -80 -300 20 Q-340 120 -230 140" fill="none" stroke="#0B0D10" stroke-width="34" stroke-linecap="round"/><path d="M140 10 Q260 -80 300 20 Q340 120 230 140" fill="none" stroke="#0B0D10" stroke-width="34" stroke-linecap="round"/>';
    default:
      return '<path d="M0 -170 L45 -55 L170 -50 L70 30 L105 155 L0 85 L-105 155 L-70 30 L-170 -50 L-45 -55 Z" fill="#0B0D10"/>';
  }
}

function makeAutoCover(game, category, title) {
  const accent = game.accent;
  const accent2 = game.accent2;
  const ink = game.ink;
  const name = escapeXml(game.shortName.toUpperCase());
  const size = name.length > 16 ? 82 : name.length > 11 ? 104 : 132;
  const label = escapeXml(`${category} · Respawn Weekly`);
  const widest = Math.min(1420, Math.max(720, name.length * size * 0.72));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" role="img" aria-label="${escapeXml(`Editorial cover for ${title}`)}">
  <defs>
    <pattern id="dots" width="28" height="28" patternUnits="userSpaceOnUse">
      <circle cx="5" cy="5" r="3" fill="${accent}" opacity="0.2"/>
    </pattern>
    <pattern id="stripes" width="54" height="54" patternUnits="userSpaceOnUse" patternTransform="rotate(-24)">
      <rect width="27" height="54" fill="${accent2}" opacity="0.14"/>
    </pattern>
  </defs>
  <rect width="1600" height="900" fill="${ink}"/>
  <rect width="1600" height="900" fill="url(#stripes)"/>
  <rect width="1600" height="900" fill="url(#dots)"/>

  <circle cx="1200" cy="350" r="360" fill="${accent}"/>
  <circle cx="1200" cy="350" r="360" fill="none" stroke="${ink}" stroke-width="16" stroke-dasharray="34 24"/>
  <circle cx="1200" cy="350" r="250" fill="${accent2}" opacity="0.92"/>
  <g transform="translate(1200 350) scale(0.86)">${sigilMotif(game.sigil)}</g>

  <g transform="translate(80 76)">
    <rect x="0" y="0" width="${label.length * 18 + 56}" height="58" rx="29" fill="${accent}" stroke="#0B0D10" stroke-width="6"/>
    <text x="30" y="38" font-family="'Courier New', monospace" font-weight="700" font-size="27" fill="#0B0D10" letter-spacing="2.5">${label.toUpperCase()}</text>
  </g>

  <text x="78" y="806" font-family="'Arial Black', Impact, sans-serif" font-size="${size}" fill="${accent2}" opacity="0.55" textLength="${Math.min(1420, widest)}" lengthAdjust="spacingAndGlyphs">${name}</text>
  <text x="68" y="792" font-family="'Arial Black', Impact, sans-serif" font-size="${size}" fill="#FFFDF8" textLength="${Math.min(1420, widest)}" lengthAdjust="spacingAndGlyphs">${name}</text>
  <path d="M78 836 H${Math.min(1480, 78 + Math.round(widest))}" stroke="${accent}" stroke-width="12" stroke-linecap="round"/>
  <text x="1526" y="852" text-anchor="end" font-family="'Courier New', monospace" font-weight="700" font-size="25" fill="#FFFDF8" letter-spacing="3">WEEKLY DROP</text>
</svg>
`;
}

function frontMatter(article, gameSlug, dateString) {
  const q = (value) => JSON.stringify(String(value));
  return `---
title: ${q(article.title)}
game: ${q(gameSlug)}
category: ${q(article.category)}
difficulty: ${q(article.difficulty)}
readTime: ${article.readTime}
excerpt: ${q(article.excerpt)}
cover: ${q(article.cover)}
coverAlt: ${q(article.coverAlt)}
author: "Respawn Weekly Staff"
publishedAt: ${dateString}
updatedAt: ${dateString}
featured: false
editorsPick: false
tags: ${JSON.stringify(article.tags)}
quickTips:
${article.quickTips.map((tip) => `  - ${q(tip)}`).join('\n')}
---
`;
}

/* -------------------------------------------------------------------------- */
/* Main                                                                       */
/* -------------------------------------------------------------------------- */

async function main() {
  const now = new Date();
  const today = ymd(now);
  log(`Weekly desk starting · ${now.toISOString()} · provider=${PROVIDER}${DRY_RUN ? ' · DRY RUN' : ''}`);

  const gamesData = JSON.parse(await fs.readFile(GAMES_FILE, 'utf8'));
  const articleFiles = (await fs.readdir(ARTICLES_DIR)).filter((file) => file.endsWith('.md'));
  const existingPosts = [];
  for (const file of articleFiles) {
    const raw = await fs.readFile(path.join(ARTICLES_DIR, file), 'utf8');
    const front = raw.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
    const titleMatch = front.match(/^title:\s*(.+)$/m);
    const gameMatch = front.match(/^game:\s*(.+)$/m);
    let title = titleMatch?.[1]?.trim() ?? file.replace(/\.md$/, '');
    if (title.startsWith('"') || title.startsWith("'")) {
      try {
        title = JSON.parse(title.startsWith("'") ? `"${title.slice(1, -1)}"` : title);
      } catch {
        title = title.replace(/^["']|["']$/g, '');
      }
    }
    const game = (gameMatch?.[1]?.trim() ?? '').replace(/^["']|["']$/g, '');
    existingPosts.push({ id: file.replace(/\.md$/, ''), title, game });
  }

  // 1. Live Steam snapshot
  log('Fetching Steam most-played chart and store details…');
  const candidates = await fetchSteamCandidates(gamesData, existingPosts);
  log(`Loaded ${candidates.length} candidates. Top 5: ${candidates.slice(0, 5).map((c) => c.name).join(', ')}`);

  // 2. Scout
  log('Scout agent: choosing this week’s game and angle…');
  const scoutMessages = buildScoutMessages(candidates);
  const brief = await askJson({
    label: 'Scout',
    system: scoutMessages.system,
    user: scoutMessages.user,
    validate: (data) => validateScout(data, candidates),
    maxAttempts: 2,
    maxTokens: 900,
    temperature: 0.55,
  });
  const candidate = brief.candidate;
  log(`Scout picked: ${candidate.name} (appid ${candidate.appid}) · "${brief.title}" [${brief.category}/${brief.difficulty}]`);

  // 3. Resolve game record (existing or new)
  let game = candidate.existingSlug ? gamesData.games.find((g) => g.slug === candidate.existingSlug) : null;
  const isNewGame = !game;
  if (!game) {
    game = buildNewGame(candidate, gamesData.games, now);
    log(`New game hub will be created: ${game.name} → /games/${game.slug}/`);
  } else {
    game.steam.peak = Math.max(Number(game.steam.peak) || 0, candidate.peak);
    game.steam.peakLabel = compactNumber(game.steam.peak);
    game.steam.note = `#${candidate.rank} most played on Steam this week`;
  }

  const existingTitles = existingPosts.filter((post) => post.game === game.slug).map((post) => post.title);
  const ctx = { game, candidate, brief, existingTitles };

  // 4. Writer — markdown body only
  log('Writer agent: drafting the guide…');
  const writerMessages = buildWriterMessages(brief, ctx);
  const draftBody = await askMarkdown({
    label: 'Writer',
    system: writerMessages.system,
    user: writerMessages.user,
    validate: (raw) => validateBody(raw, ctx),
    maxAttempts: 2,
    maxTokens: 1600,
    temperature: 0.68,
  });
  const draft = fallbackMetadata(ctx, draftBody);
  log(`Writer draft: "${draft.title}" · ${countWords(draft.body)} words · ${sectionCount(draft.body)} sections`);

  // 5. Editor — metadata + small fixes (best effort; a failure keeps the valid draft)
  let edited = { article: draft, changed: 0 };
  try {
    log('Editor agent: checking the draft…');
    const editorMessages = buildEditorMessages(draft, brief, ctx);
    const edit = await askJson({
      label: 'Editor',
      system: editorMessages.system,
      user: editorMessages.user,
      validate: (data) => validateEditor(data, ctx, draft),
      maxAttempts: 2,
      maxTokens: 1200,
      temperature: 0.35,
    });
    edited = applyEditor(draft, edit, ctx);
    log(`Editor notes: ${edit.notes || '(none)'} · ${edited.changed} replacement(s) applied · approved=${edit.approved}`);
  } catch (error) {
    log(`Editor skipped: ${error.message}`);
  }

  const finalDraft = edited.article;

  // 6. Assemble article + file names
  let slug = slugify(finalDraft.title, 70);
  let suffix = 2;
  while (
    existingPosts.some((post) => post.id === slug) ||
    (await fs
      .access(path.join(ARTICLES_DIR, `${slug}.md`))
      .then(() => true)
      .catch(() => false))
  ) {
    slug = `${slugify(finalDraft.title, 60)}-${suffix}`;
    suffix += 1;
  }

  const words = countWords(finalDraft.body);
  const readTime = Math.max(2, Math.min(12, Math.round(words / 190)));
  const coverPath = `/images/covers/auto-${slug}.svg`;
  const article = {
    ...finalDraft,
    category: brief.category,
    difficulty: brief.difficulty,
    readTime,
    cover: coverPath,
    slug,
  };

  const monday = mondayOfWeekUTC(now);
  const issue = Math.max(1, Math.round((monday.getTime() - ANCHOR_MONDAY) / (7 * 86400000)) + 1);
  gamesData.issue = issue;
  gamesData.weekLabel = `Week of ${longDate(monday)}`;
  gamesData.updatedAt = today;
  gamesData.steamSnapshot = `Steam snapshot · ${longDate(now)}. Counts move hourly.`;
  if (isNewGame) gamesData.games.push(game);

  const markdown = `${frontMatter(article, game.slug, today)}

${article.body}
`;
  const coverSvg = makeAutoCover(game, article.category, article.title);
  const steamSnapshot = {
    generatedAt: now.toISOString(),
    source: 'https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/',
    note: 'Weekly peak concurrent players from the Steam most-played chart, with store details for each entry.',
    entries: candidates.map((c) => ({
      rank: c.rank,
      appid: c.appid,
      name: c.name,
      type: c.type,
      peakInGame: c.peak,
      isFree: c.isFree,
      existingSlug: c.existingSlug,
    })),
  };

  // 7. Validate one last time before writing anything
  ensureNoBanned(markdown);
  if (countWords(article.body) < 320) throw new Error('Final article is too short');

  if (DRY_RUN) {
    const previewMd = path.join(os.tmpdir(), 'respawn-weekly-preview.md');
    const previewSvg = path.join(os.tmpdir(), 'respawn-weekly-preview.svg');
    await fs.writeFile(previewMd, markdown, 'utf8');
    await fs.writeFile(previewSvg, coverSvg, 'utf8');
    log('DRY RUN — nothing written to the repository.');
    log(`Would publish: "${article.title}"`);
    log(`Slug: ${slug} · ${words} words · ${readTime} min read · game=${game.slug} (${isNewGame ? 'new hub' : 'existing hub'})`);
    log(`Cover: ${coverPath}`);
    log(`Preview: ${previewMd}`);
    log(`Excerpt: ${article.excerpt}`);
    log(`Quick tips: ${article.quickTips.length} · Tags: ${article.tags.join(', ')}`);
    log('--- preview body ---');
    console.log(article.body);
    return;
  }

  // 8. Write everything
  await fs.mkdir(COVERS_DIR, { recursive: true });
  await fs.writeFile(path.join(ARTICLES_DIR, `${slug}.md`), markdown, 'utf8');
  await fs.writeFile(path.join(COVERS_DIR, `auto-${slug}.svg`), coverSvg, 'utf8');
  await fs.writeFile(GAMES_FILE, `${JSON.stringify(gamesData, null, 2)}\n`, 'utf8');
  await fs.writeFile(STEAM_FILE, `${JSON.stringify(steamSnapshot, null, 2)}\n`, 'utf8');

  log('Published to the working tree:');
  log(`  src/content/articles/${slug}.md`);
  log(`  public/images/covers/auto-${slug}.svg`);
  log(`  src/data/games.json (issue ${issue}, ${gamesData.weekLabel})`);
  log(`  src/data/steam.json`);
  log(`NEW_ARTICLE=${article.title}`);
  log(`NEW_GUIDE_PATH=/guides/${slug}/`);
}

main().catch((error) => {
  console.error('[weekly-desk] FAILED:', error?.stack || error);
  process.exit(1);
});
