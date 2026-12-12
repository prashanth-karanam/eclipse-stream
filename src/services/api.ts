import { MediaCategory, MediaItem, MediaSourceType } from '../types/media';
import { IN_SITE_EMBED_SERVERS } from '../data/fmhySources';

export interface CatalogResponse {
  items: MediaItem[];
  sections?: {
    movies: MediaItem[];
    series: MediaItem[];
    anime: MediaItem[];
    manhwa: MediaItem[];
    manga: MediaItem[];
    kdrama: MediaItem[];
  };
  page: number;
  category: string;
}

export async function fetchCatalog(
  category: MediaCategory = 'all',
  page = 1,
  language?: string
): Promise<CatalogResponse> {
  const params = new URLSearchParams({ category, page: String(page) });
  if (language && language !== 'all') params.set('language', language);
  const res = await fetch(`/api/catalog?${params.toString()}`);
  if (!res.ok) {
    throw new Error('Unable to load catalog');
  }
  return await res.json();
}

export async function searchMedia(query: string, category: MediaCategory = 'all'): Promise<MediaItem[]> {
  const clean = query.trim();
  if (!clean) return [];
  const res = await fetch(`/api/search?q=${encodeURIComponent(clean)}&category=${encodeURIComponent(category)}`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.items || [];
}

export async function fetchMediaDetails(source: MediaSourceType, sourceId: string): Promise<MediaItem> {
  const res = await fetch(`/api/details/${encodeURIComponent(source)}/${encodeURIComponent(sourceId)}`);
  if (!res.ok) {
    throw new Error('Unable to load media details');
  }
  return await res.json();
}

export async function fetchManhwaPages(chapterId: string): Promise<string[]> {
  const res = await fetch(`/api/manhwa/pages/${encodeURIComponent(chapterId)}`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.pages || [];
}

export interface TmdbResolution {
  tmdbId: number;
  matchedTitle?: string;
  /** TMDB season that holds this anime arc. */
  tmdbSeason?: number;
  /** Episodes to add: this title's episode 1 is TMDB episode episodeBase + 1. */
  episodeBase?: number;
  episodeCount?: number;
}

export async function resolveTmdbId(
  title: string,
  type: 'tv' | 'movie' = 'tv',
  year?: string | number,
  episodes?: number
): Promise<TmdbResolution | null> {
  const params = new URLSearchParams({ title, type });
  if (year) params.set('year', String(year));
  if (episodes) params.set('episodes', String(episodes));
  const res = await fetch(`/api/resolve-tmdb?${params.toString()}`);
  if (!res.ok) return null;
  const data = await res.json();
  return data?.tmdbId ? (data as TmdbResolution) : null;
}

/**
 * Where this title's episode sits in TMDB. An anime arc that shares one TMDB
 * season with other arcs gets the episode offset added.
 */
export function mapTmdbEpisode(
  media: MediaItem,
  season = 1,
  episode = 1
): { season: number; episode: number } {
  return {
    season: media.tmdbSeason || season,
    episode: episode + (media.episodeBase || 0),
  };
}

/** Source order per kind of title: the first healthy one becomes the default. */
// Ad-light hosts ordered by tested cold/incognito playback reliability.
const ORDER_BY_CATEGORY: Record<string, string[]> = {
  anime: ['vidlink', 'vidrock', 'vidfast', 'vidsrc-me'],
  kdrama: ['vidlink', 'filmu', 'vidfast', 'vidrock', 'cinemaos', 'mapple', 'catflix', 'viduki-2'],
  movies: ['vidlink', 'vidfast', 'filmu', 'vidrock', 'catflix', 'cinemaos', 'mapple', 'viduki'],
  series: ['vidlink', 'vidfast', 'filmu', 'vidrock', 'catflix', 'cinemaos', 'mapple', 'viduki'],
};

export function getAvailableServersForMedia(media: MediaItem) {
  const isAnimated =
    media.category === 'anime' ||
    (media.genres || []).some((g) => ['animation', 'anime'].includes(g.toLowerCase()));

  const animeServers = IN_SITE_EMBED_SERVERS.filter(
    (server) => server.category === 'anime' && isAnimated && Boolean(media.sourceId)
  );
  const universalServers = IN_SITE_EMBED_SERVERS.filter(
    (server) => server.category === 'universal' && Boolean(media.tmdbId)
  );
  const trailerServers = IN_SITE_EMBED_SERVERS.filter(
    (server) => server.category === 'trailer' && Boolean(media.trailerYoutubeId)
  );

  // Order by importance for the current category and genre: a source that is
  // strongest for this kind of title moves up, the rest keep their rank.
  const order = ORDER_BY_CATEGORY[isAnimated ? 'anime' : media.category] || [];
  const ranked = [...animeServers, ...universalServers].sort((a, b) => {
    const score = (server: (typeof universalServers)[number]) => {
      const index = order.indexOf(server.id);
      if (index !== -1) return index;
      const matches = server.strengths.includes(media.category) || (isAnimated && server.strengths.includes('anime'));
      return 100 + server.basePriority - (matches ? 10 : 0);
    };
    return score(a) - score(b);
  });

  return [...ranked, ...trailerServers];
}

/** Ask the server which sources answer for this exact title and episode. */
export async function fetchSourceHealth(
  media: MediaItem,
  season = 1,
  episode = 1
): Promise<Record<string, boolean>> {
  if (!media.tmdbId && !media.malId) return {};
  const mapped = mapTmdbEpisode(media, season, episode);
  const params = new URLSearchParams({
    id: media.tmdbId ? String(media.tmdbId) : '',
    type: media.type === 'movie' || media.category === 'movies' ? 'movie' : 'tv',
    season: String(season),
    episode: String(episode),
    tseason: String(mapped.season),
    epbase: String(mapped.episode - episode),
  });
  if (media.source === 'anilist-anime') params.set('anilist', String(media.sourceId));
  if (media.malId) params.set('mal', String(media.malId));
  try {
    const res = await fetch(`/api/sources/health?${params.toString()}`);
    if (!res.ok) return {};
    const data = await res.json();
    return data.status || {};
  } catch {
    return {};
  }
}

export function buildEmbedUrl(
  media: MediaItem,
  serverId: string,
  season = 1,
  episode = 1
): string | null {
  const server = IN_SITE_EMBED_SERVERS.find((s) => s.id === serverId);
  if (!server) return null;
  // Anime players count episodes inside the arc, TMDB players inside the season.
  const target = server.needsAnimeId ? { season, episode } : mapTmdbEpisode(media, season, episode);
  return server.buildUrl({
    tmdbId: media.tmdbId,
    malId: media.malId,
    anilistId: media.source === 'anilist-anime' ? media.sourceId : undefined,
    season: target.season,
    episode: target.episode,
    type: media.type === 'movie' || media.category === 'movies' ? 'movie' : 'tv',
    trailerYoutubeId: media.trailerYoutubeId,
  });
}
