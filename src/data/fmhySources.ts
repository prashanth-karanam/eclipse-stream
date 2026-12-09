export interface EmbedServer {
  id: string;
  name: string;
  label: string;
  category: 'universal' | 'anime' | 'trailer';
  /** Lower basePriority wins. */
  basePriority: number;
  /** Categories / genres where this source has the strongest catalogue. */
  strengths: Array<'movies' | 'series' | 'anime' | 'kdrama' | 'manga' | 'manhwa'>;
  /** Set when the source needs the AniList id instead of a TMDB id. */
  needsAnimeId?: boolean;
  buildUrl: (params: {
    tmdbId?: string | number;
    malId?: string | number;
    anilistId?: string | number;
    season?: number;
    episode?: number;
    type: 'movie' | 'tv';
    trailerYoutubeId?: string;
  }) => string | null;
}

/**
 * Every entry is TMDB (or AniList) based, so one title works on all of them.
 * The server checks each URL live (status, frame headers, empty-content text)
 * and the player lists only the sources that passed, best first.
 *
 * Removed after live checks: vidsrc.cc (522), embed.su / vidsrc.rip /
 * 111movies / vidbinge / vidplay / vidnest (parked or crashed),
 * multiembed (frame blocked), videm / vidrift (404), vidbolt (404).
 *
 * Asian drama round (Dec 2026): 2embed (page now serves a nested player),
 * filmu (direct HLS), cinemaos and mapple passed the live check with real
 * K-drama, Thai BL and Chinese drama titles. Dead or blocked with the same
 * titles: vidsrc.sh / vidsrc2.ru / autoembed / vaplayer ("media not found"),
 * vidsrc.pm (empty), vidsrc.su (no TV), peachify (404), vidrift (403),
 * vidspark (DNS), embedmaster (Cloudflare turnstile), vidnest (no match).
 *
 * Removed later: nontongo (its page carries popunder ad code and opened a
 * shop page as a pop-up). The server now rejects any host whose page has
 * pop-up ad code, so a host like it cannot return.
 *
 * Ad round (Dec 2026): dropped the hosts that stack pop-ups and full-screen
 * overlays over the video - 2embed (nests the ad-heavy vidsrc.buzz player),
 * autoembed, vidsrc.party, primesrc, vidnext and the viduki 3 / 4 shells.
 * A sandbox on the frame was tried and removed: Filmu and VidLink both answer
 * "playback blocked, remove the sandbox attribute". The frame keeps a strict
 * allow list instead, so it cannot open a tab or replace this page.
 */
export const IN_SITE_EMBED_SERVERS: EmbedServer[] = [
  {
    id: 'vidrock',
    name: 'VidRock',
    label: 'Best all-round',
    category: 'universal',
    basePriority: 1,
    strengths: ['movies', 'series', 'anime', 'kdrama'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://vidrock.net/movie/${tmdbId}`
          : `https://vidrock.net/tv/${tmdbId}/${season}/${episode}`
        : null,
  },
  {
    id: 'fmfau',
    name: 'FMFAU',
    label: 'Open-source fork',
    category: 'universal',
    basePriority: 2,
    strengths: ['movies', 'series', 'anime'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://fmfau.com/media/tmdb-movie-${tmdbId}`
          : `https://fmfau.com/media/tmdb-tv-${tmdbId}/${season}/${episode}`
        : null,
  },
  {
    id: 'catflix',
    name: 'Catflix',
    label: '9 sources inside',
    category: 'universal',
    basePriority: 3,
    strengths: ['movies', 'series'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://catflix.mov/media/tmdb-movie-${tmdbId}`
          : `https://catflix.mov/media/tmdb-tv-${tmdbId}/${season}/${episode}`
        : null,
  },
  {
    id: 'vidlink',
    name: 'VidLink',
    label: 'HD mirror',
    category: 'universal',
    basePriority: 2,
    strengths: ['movies', 'series', 'kdrama', 'anime'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://vidlink.pro/movie/${tmdbId}?primaryColor=ffffff&secondaryColor=a1a1aa&autoplay=true`
          : `https://vidlink.pro/tv/${tmdbId}/${season}/${episode}?primaryColor=ffffff&secondaryColor=a1a1aa&autoplay=true`
        : null,
  },
  {
    id: 'vidfast',
    name: 'VidFast',
    label: 'Best for anime',
    category: 'universal',
    basePriority: 3,
    strengths: ['anime', 'series', 'movies'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://vidfast.vc/movie/${tmdbId}?autoPlay=true`
          : `https://vidfast.vc/tv/${tmdbId}/${season}/${episode}?autoPlay=true`
        : null,
  },
  {
    id: 'viduki',
    name: 'Viduki',
    label: 'Mirror',
    category: 'universal',
    basePriority: 7,
    strengths: ['movies', 'series'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://www.viduki.net/1/movie/${tmdbId}`
          : `https://www.viduki.net/1/tv/${tmdbId}/${season}/${episode}`
        : null,
  },
  {
    id: 'viduki-2',
    name: 'Viduki 2',
    label: 'Multi-language',
    category: 'universal',
    basePriority: 8,
    strengths: ['kdrama', 'anime'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://www.viduki.net/2/movie/${tmdbId}`
          : `https://www.viduki.net/2/tv/${tmdbId}/${season}/${episode}`
        : null,
  },
  {
    id: 'vidsrc-me',
    name: 'VidSrc ME',
    label: 'Anime sub / dub',
    category: 'anime',
    basePriority: 20,
    strengths: ['anime'],
    buildUrl: ({ malId, episode = 1 }) =>
      malId ? `https://vidsrc.me/embed/anime?mal=${malId}&ep=${episode}` : null,
  },
  {
    id: 'filmu',
    name: 'Filmu',
    label: 'Direct stream + subs',
    category: 'universal',
    basePriority: 14,
    strengths: ['kdrama', 'series', 'movies'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://embed.filmu.in/movie/${tmdbId}`
          : `https://embed.filmu.in/tv/${tmdbId}/${season}/${episode}`
        : null,
  },
  {
    id: 'cinemaos',
    name: 'Cinemaos',
    label: 'BL / GL friendly',
    category: 'universal',
    basePriority: 15,
    strengths: ['kdrama', 'series', 'movies'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://cinemaos.in/watch/movie/${tmdbId}`
          : `https://cinemaos.in/watch/tv/${tmdbId}?season=${season}&episode=${episode}`
        : null,
  },
  {
    id: 'mapple',
    name: 'Mapple',
    label: 'Drama mirror',
    category: 'universal',
    basePriority: 16,
    strengths: ['kdrama', 'series', 'movies'],
    buildUrl: ({ tmdbId, season = 1, episode = 1, type }) =>
      tmdbId
        ? type === 'movie'
          ? `https://mapple.rip/watch/movie/${tmdbId}`
          : `https://mapple.rip/watch/tv/${tmdbId}/${season}/${episode}`
        : null,
  },
  {
    id: 'trailer',
    name: 'Official Trailer',
    label: 'YouTube',
    category: 'trailer',
    basePriority: 99,
    strengths: [],
    buildUrl: ({ trailerYoutubeId }) =>
      trailerYoutubeId
        ? `https://www.youtube.com/embed/${trailerYoutubeId}?autoplay=1&rel=0`
        : null,
  },
];
