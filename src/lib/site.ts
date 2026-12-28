import gamesData from '../data/games.json';

export const SITE = {
  name: 'Respawn Weekly',
  tagline: 'Play sharper. Stay ahead.',
  description:
    'Sharp tips, tricks and tutorials for the games everyone is playing. One new guide every Monday.',
  author: 'Respawn Weekly Staff',
  locale: 'en',
  email: 'hello@respawn.weekly',
};

export type Game = (typeof gamesData.games)[number];

export const games: Game[] = gamesData.games;
export const issue = gamesData.issue;
export const weekLabel = gamesData.weekLabel;
export const updatedAt = gamesData.updatedAt;
export const steamSnapshot = gamesData.steamSnapshot;

export function getGame(slug: string): Game | undefined {
  return games.find((game) => game.slug === slug);
}

export function gameName(slug: string): string {
  return getGame(slug)?.name ?? slug;
}

/** Prefix an internal path with the configured base URL. */
export function url(path = ''): string {
  const base = import.meta.env.BASE_URL || '/';
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  const cleanPath = path.replace(/^\/+/, '');
  return `${cleanBase}${cleanPath}`;
}

/** Absolute URL, for canonical tags, Open Graph and RSS. */
export function absoluteUrl(path = '', site?: URL | string): string {
  const origin = site ? new URL(site.toString()).origin : '';
  return `${origin}${url(path)}`;
}

export function formatDate(date: Date | string): string {
  const value = typeof date === 'string' ? new Date(date) : date;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(value);
}

export function formatShortDate(date: Date | string): string {
  const value = typeof date === 'string' ? new Date(date) : date;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(value);
}

export function toIsoDate(date: Date | string): string {
  const value = typeof date === 'string' ? new Date(date) : date;
  return value.toISOString().slice(0, 10);
}

/** Games ordered by the Steam player snapshot, largest first. */
export const hotGames = [...games].sort(
  (a, b) => b.steam.players - a.steam.players,
);

/** Next Monday at 08:00 UTC, used for the weekly drop countdown. */
export function nextDropDate(now = new Date()): Date {
  const result = new Date(now);
  const day = result.getUTCDay();
  const daysUntilMonday = ((8 - day) % 7) || 7;
  result.setUTCDate(result.getUTCDate() + daysUntilMonday);
  result.setUTCHours(8, 0, 0, 0);
  return result;
}
