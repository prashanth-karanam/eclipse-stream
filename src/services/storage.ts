import { MediaItem, WatchlistItem, UserStats } from '../types/media';

/**
 * How many episodes or chapters this title really has. 0 means the source did
 * not say, so the counter must not invent "1" and mark the title completed.
 */
export function getKnownTotal(media?: MediaItem | null): number {
  if (!media) return 0;
  const seasonSum = (media.seasons || []).reduce(
    (sum, season) => sum + (Number(season?.episodeCount) || 0),
    0
  );
  const counts = [
    Number(media.totalEpisodes) || 0,
    Number(media.totalChapters) || 0,
    seasonSum,
    (media.chapters || []).length,
  ];
  return Math.max(0, ...counts);
}

/** Sets the total in the listed watchlist item and fixes a fake "1 of 1" completion. */
export function normaliseWatchItem(item: WatchlistItem): WatchlistItem {
  const known = getKnownTotal(item.media);
  if (known > 0) {
    const progress = Math.min(item.progress, known);
    const completed = progress >= known;
    if (item.total === known && item.progress === progress && completed === (item.status === 'completed')) {
      return item;
    }
    return {
      ...item,
      total: known,
      progress,
      status: completed ? 'completed' : item.status === 'completed' ? 'watching' : item.status,
    };
  }
  if (item.media.type === 'movie' || item.total > 1 || item.progress > 1) return item;
  // Old entry saved with the fallback total of 1. Keep it as in progress.
  return {
    ...item,
    total: Math.max(item.progress, 1),
    status: item.status === 'completed' ? 'watching' : item.status,
    completedAt: undefined,
  };
}

const WATCHLIST_KEY = 'eclipse_watchlist_v3';
const STREAK_KEY = 'eclipse_streak_v3';
const THEME_KEY = 'eclipse_theme';

export function getStoredTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {}
  return 'light';
}

export function setStoredTheme(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
}

export function getStoredWatchlist(): WatchlistItem[] {
  try {
    const raw = localStorage.getItem(WATCHLIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && item.mediaId && item.media && item.media.source);
  } catch {
    return [];
  }
}

export function setStoredWatchlist(list: WatchlistItem[]): void {
  try {
    localStorage.setItem(WATCHLIST_KEY, JSON.stringify(list));
  } catch {}
}

export function checkAndUpdateStreak(): number {
  try {
    const raw = localStorage.getItem(STREAK_KEY);
    const today = new Date().toISOString().slice(0, 10);
    if (!raw) {
      localStorage.setItem(STREAK_KEY, JSON.stringify({ count: 1, lastDate: today }));
      return 1;
    }
    const data = JSON.parse(raw);
    if (data.lastDate === today) return data.count || 1;
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const next = data.lastDate === yesterday ? (data.count || 1) + 1 : 1;
    localStorage.setItem(STREAK_KEY, JSON.stringify({ count: next, lastDate: today }));
    return next;
  } catch {
    return 1;
  }
}

export function calculateUserStats(watchlist: WatchlistItem[], streakDays: number): UserStats {
  let episodesWatched = 0;
  let chaptersRead = 0;
  let completedCount = 0;
  let inProgressCount = 0;
  const categoryBreakdown: Record<string, number> = {
    movies: 0,
    series: 0,
    anime: 0,
    manga: 0,
    manhwa: 0,
    kdrama: 0,
  };

  for (const item of watchlist) {
    const cat = item.media.category || 'movies';
    categoryBreakdown[cat] = (categoryBreakdown[cat] || 0) + 1;

    if (item.status === 'completed') completedCount++;
    else if (item.status === 'watching') inProgressCount++;

    if (cat === 'manhwa' || cat === 'manga') {
      chaptersRead += item.progress;
    } else if (cat === 'movies') {
      if (item.progress > 0 || item.status === 'completed') episodesWatched += 1;
    } else {
      episodesWatched += item.progress;
    }
  }

  const movieCount = watchlist.filter(
    (i) => i.media.category === 'movies' && (i.progress > 0 || i.status === 'completed')
  ).length;
  const standardEpisodes = Math.max(0, episodesWatched - movieCount);
  const totalHoursWatched = Math.round(standardEpisodes * 0.42 + movieCount * 1.9 + chaptersRead * 0.1);
  const totalDaysWatched = Number((totalHoursWatched / 24).toFixed(1));

  return {
    totalHoursWatched,
    totalDaysWatched,
    completedCount,
    inProgressCount,
    episodesWatched,
    chaptersRead,
    streakDays,
    categoryBreakdown,
  };
}
