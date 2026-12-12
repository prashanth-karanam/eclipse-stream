import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import dns from 'dns';

// Avoid broken IPv6 timeouts on dual-stack Windows ISPs when reaching TMDB/embed hosts.
dns.setDefaultResultOrder('ipv4first');
import { Readable } from 'stream';
import { gzip } from 'zlib';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { IN_SITE_EMBED_SERVERS } from './src/data/fmhySources';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const TMDB_API_KEY = process.env.TMDB_API_KEY || '15d2ea6d0dc1d476efbca3eba2b9bbfb';
const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_ALT_BASE = 'https://api.tmdb.org/3';
let activeTmdbBase = TMDB_BASE;
const TMDB_IMG_W500 = 'https://image.tmdb.org/t/p/w500';
const TMDB_IMG_W185 = 'https://image.tmdb.org/t/p/w185';
const TMDB_IMG_ORIG = 'https://image.tmdb.org/t/p/original';
const ANILIST_URL = 'https://graphql.anilist.co';
const MANGADEX_BASE = 'https://api.mangadex.org';

const TMDB_GENRE_MAP: Record<number, string> = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime',
  99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History',
  27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Sci-Fi',
  10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western',
  10759: 'Action & Adventure', 10762: 'Kids', 10763: 'News', 10764: 'Reality',
  10765: 'Sci-Fi & Fantasy', 10766: 'Soap', 10767: 'Talk', 10768: 'War & Politics',
};

// Simple in-memory TTL cache
interface CacheEntry {
  expiresAt: number;
  data: unknown;
}
const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached(key: string, data: unknown, ttlMs = CACHE_TTL_MS): void {
  if (cache.size > 300) {
    const firstKey = cache.keys().next().value;
    if (firstKey) cache.delete(firstKey);
  }
  cache.set(key, { expiresAt: Date.now() + ttlMs, data });
}

/** Shared work: two callers that ask the same thing wait on one upstream call. */
const pendingCalls = new Map<string, Promise<any>>();

function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const running = pendingCalls.get(key);
  if (running) return running as Promise<T>;
  const job = run().finally(() => pendingCalls.delete(key));
  pendingCalls.set(key, job);
  return job;
}

async function fetchJson(url: string, init?: RequestInit, timeoutMs = 8000): Promise<any> {
  const method = (init?.method || 'GET').toUpperCase();
  const key =
    method === 'GET'
      ? `json:${url}`
      : `json:${method}:${url}:${String(init?.body || '')}`;
  return once(key, () => fetchJsonRaw(url, init, timeoutMs));
}

async function fetchJsonOnce(url: string, init?: RequestInit, timeoutMs = 8000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': 'EclipseStream/2.0',
        'Accept': 'application/json',
        ...(init?.headers || {}),
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonRaw(url: string, init?: RequestInit, timeoutMs = 8000): Promise<any> {
  const isTmdb = url.startsWith(TMDB_BASE);
  const primaryUrl = isTmdb ? url.replace(TMDB_BASE, activeTmdbBase) : url;
  const primary = await fetchJsonOnce(primaryUrl, init, timeoutMs);
  if (primary !== null) return primary;

  if (isTmdb) {
    const altBase = activeTmdbBase === TMDB_BASE ? TMDB_ALT_BASE : TMDB_BASE;
    const fallback = await fetchJsonOnce(url.replace(TMDB_BASE, altBase), init, timeoutMs);
    if (fallback !== null) {
      activeTmdbBase = altBase;
      return fallback;
    }
  }
  return null;
}

const MANGAPILL = 'https://mangapill.com';
const PILL_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const PROBE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** Page text that means the source has nothing for this title. */
const EMPTY_SOURCE_MARKERS = [
  "couldn't find this content",
  'could not find this content',
  "we couldn't find",
  'content not found',
  'no sources available',
  'video not found',
  'this title is not available',
  'not available right now',
  'media not found',
  'no server available',
];

/** Page code that opens ad pop-ups, such as a shop page, on load or click. */
const AD_POPUP_MARKERS = ['popunder', 'popads', 'adsterra', 'fensishop', 'fensi.shop'];

/** Read the start of a page, and stop as soon as the answer is known. */
async function readPageHead(res: globalThis.Response, maxBytes = 120000): Promise<string> {
  const body = res.body as any;
  if (!body?.getReader) return (await res.text()).slice(0, maxBytes);
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      chunks.push(buf);
      total += buf.length;
      const text = Buffer.concat(chunks).toString('utf8').toLowerCase();
      if (
        EMPTY_SOURCE_MARKERS.some((marker) => text.includes(marker)) ||
        AD_POPUP_MARKERS.some((marker) => text.includes(marker))
      ) {
        break;
      }
    }
  } finally {
    try {
      reader.cancel();
    } catch {
      // The stream may already be closed.
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A source is usable unless it explicitly blocks framing, 404s, or shows empty/ad markers. */
async function isSourceFrameable(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': PROBE_UA, Accept: 'text/html' },
    });
    if (res.status === 404 || res.status === 410 || res.status >= 500) return false;
    // Some hosts return 403/429 to Node fetch (bot protection) yet play fine inside an iframe.
    if (!res.ok) return true;
    const xfo = (res.headers.get('x-frame-options') || '').toLowerCase();
    if (xfo.includes('deny') || xfo.includes('sameorigin')) return false;
    const csp = (res.headers.get('content-security-policy') || '').toLowerCase();
    const frameAncestors = (csp.match(/frame-ancestors[^;]*/) || [''])[0];
    if (frameAncestors && !frameAncestors.includes('*') && !frameAncestors.includes('http')) return false;

    // Some players answer 200 and then show "We couldn't find this content".
    const text = (await readPageHead(res)).toLowerCase();
    if (EMPTY_SOURCE_MARKERS.some((marker) => text.includes(marker))) return false;
    // A host that opens pop-up ads is dropped, even when its player works.
    if (AD_POPUP_MARKERS.some((marker) => text.includes(marker))) return false;
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================================
// MANGAPILL SOURCE (same shape as a Mihon extension: search, chapters, pages)
// ============================================================================

async function fetchHtml(url: string, timeoutMs = 12000): Promise<string | null> {
  return once(`html:${url}`, () => fetchHtmlRaw(url, timeoutMs));
}

async function fetchHtmlRaw(url: string, timeoutMs = 12000): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': PILL_UA, Accept: 'text/html,application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

const titleKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

interface PillSeries {
  id: string;
  slug: string;
  title: string;
}

function parsePillSearch(html: string): PillSeries[] {
  const out: PillSeries[] = [];
  const re =
    /<a href="\/manga\/(\d+)\/([a-z0-9-]+)" class="mb-2"[^>]*>\s*<div class="mt-3 font-black[^>]*>([^<]*)<\/div>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) && out.length < 12) {
    out.push({ id: match[1], slug: match[2], title: match[3].trim() });
  }
  if (out.length === 0) {
    // Fallback: anchors only, title from the slug.
    const loose = /<a href="\/manga\/(\d+)\/([a-z0-9-]+)"/gi;
    while ((match = loose.exec(html)) && out.length < 12) {
      const slug = match[2];
      if (out.some((s) => s.id === match![1])) continue;
      out.push({ id: match[1], slug, title: slug.replace(/-/g, ' ') });
    }
  }
  return out;
}

async function searchPill(title: string): Promise<PillSeries | null> {
  const query = title.trim();
  if (!query) return null;
  const html = await fetchHtml(`${MANGAPILL}/search?q=${encodeURIComponent(query)}`);
  if (!html) return null;
  const results = parsePillSearch(html);
  if (results.length === 0) return null;
  // Strict: an exact title, or a real alternate-title match. A loose "first
  // result" pick is how you end up reading the wrong series.
  const wanted = titleKey(query);
  return (
    results.find((r) => titleKey(r.title) === wanted) ||
    results.find((r) => sameTitle(r.title, query)) ||
    null
  );
}

async function pillChapters(seriesId: string, slug: string): Promise<any[]> {
  const html = await fetchHtml(`${MANGAPILL}/manga/${seriesId}/${slug}`);
  if (!html) return [];
  const seen = new Map<string, any>();
  const re = /href="\/chapters\/(\d+-\d+)\/([a-z0-9-]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const chapterId = match[1];
    const chapterSlug = match[2];
    const num = (chapterSlug.match(/chapter-([0-9.]+)/i) || [, '0'])[1];
    if (seen.has(num)) continue;
    seen.set(num, {
      id: `pill:${chapterId}`,
      chapter: num,
      title: `Chapter ${num}`,
      pages: 1,
      externalUrl: null,
      language: 'EN',
      scanlationGroup: 'MangaPill',
      publishAt: '',
    });
  }
  return Array.from(seen.values()).sort(
    (a, b) => (parseFloat(a.chapter) || 0) - (parseFloat(b.chapter) || 0)
  );
}

async function pillPages(chapterId: string): Promise<string[]> {
  const html = await fetchHtml(`${MANGAPILL}/chapters/${chapterId}`);
  if (!html) return [];
  const pages: string[] = [];
  const re = /<img[^>]*class="js-page"[^>]*data-src="([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) pages.push(match[1]);
  if (pages.length === 0) {
    const alt = /<img[^>]*class="js-page"[^>]*src="([^"]+)"/gi;
    while ((match = alt.exec(html))) pages.push(match[1]);
  }
  return pages.map((url) => proxyImgUrl(url));
}

// ============================================================================
// ATSUMARU SOURCE (general: manga + manhwa, JSON API, no browser needed)
// ============================================================================

const ATSU_BASE = 'https://atsu.moe';
const ATSU_CDN = 'https://cdn.atsu.moe';

interface AtsuHit {
  id: string;
  title: string;
  englishTitle?: string;
}

function atsuImageUrl(image: string | null | undefined): string {
  if (!image) return '';
  if (/^https?:/i.test(image)) return image;
  if (image.startsWith('/static/')) return `${ATSU_CDN}${image}`;
  return `${ATSU_CDN}/static/${image.replace(/^\/+/, '')}`;
}

async function atsuSearch(title: string): Promise<AtsuHit | null> {
  const query = title.trim();
  if (!query) return null;
  const params = new URLSearchParams({
    q: query,
    query_by: 'title,englishTitle,otherNames',
    query_by_weights: '4,3,2',
    num_typos: '2,2,1',
    prefix: 'true,true,true',
    include_fields: 'id,title,englishTitle',
    filter_by: 'medium:=Comic && hidden:!=true',
    per_page: '20',
  });
  const data = await fetchJson(`${ATSU_BASE}/collections/manga/documents/search?${params}`, undefined, 12000);
  const hits: AtsuHit[] = (data?.hits || [])
    .map((hit: any) => hit?.document)
    .filter((doc: any) => doc?.id && doc?.title);
  if (hits.length === 0) return null;
  const wanted = titleKey(query);
  return (
    hits.find((h) => titleKey(h.title) === wanted) ||
    hits.find((h) => titleKey(h.englishTitle || '') === wanted) ||
    hits.find((h) => sameTitle(h.title, query) || sameTitle(h.englishTitle || '', query)) ||
    null
  );
}

async function atsuChapters(mangaId: string): Promise<any[]> {
  // Full list first; the manga page only carries a capped slice.
  const full = await fetchJson(`${ATSU_BASE}/api/manga/allChapters?mangaId=${mangaId}`, undefined, 15000);
  let list: any[] = full?.chapters || [];
  if (list.length === 0) {
    const page = await fetchJson(`${ATSU_BASE}/api/manga/page?id=${mangaId}`, undefined, 15000);
    list = page?.mangaPage?.chapters || [];
  }
  const seen = new Set<string>();
  const out: any[] = [];
  for (const ch of list) {
    const num = ch?.number != null ? String(ch.number) : '';
    const key = num || String(ch?.id || '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `atsu:${mangaId}:${ch.id}`,
      chapter: num || '0',
      title: ch.title || `Chapter ${num}`,
      pages: Number(ch.pageCount) || 1,
      externalUrl: null,
      language: 'EN',
      scanlationGroup: 'Atsumaru',
      publishAt: ch.createdAt ? new Date(Number(ch.createdAt)).toISOString() : '',
    });
  }
  return out.sort((a, b) => (parseFloat(a.chapter) || 0) - (parseFloat(b.chapter) || 0));
}

async function atsuPages(mangaId: string, chapterId: string): Promise<string[]> {
  const data = await fetchJson(
    `${ATSU_BASE}/api/read/chapter?mangaId=${encodeURIComponent(mangaId)}&chapterId=${encodeURIComponent(chapterId)}`,
    undefined,
    15000
  );
  const pages = data?.readChapter?.pages || [];
  return pages
    .map((page: any) => atsuImageUrl(page?.image))
    .filter(Boolean)
    .map((url: string) => proxyImgUrl(url));
}

function stripHtml(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function proxyImgUrl(url: string | null | undefined): string {
  if (!url) return '';
  return `/api/img?url=${encodeURIComponent(url)}`;
}

/** Undo proxyImgUrl, so a chapter can be saved straight from the source CDN. */
function unproxyImgUrl(url: string): string {
  if (!url) return '';
  const marker = '/api/img?url=';
  if (!url.startsWith(marker)) return url;
  try {
    return decodeURIComponent(url.slice(marker.length));
  } catch {
    return '';
  }
}

// ============================================================================
// CHAPTER DOWNLOAD: one .zip per chapter, no extra package needed
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a .zip archive without compression (method 0). */
function buildZip(files: { name: string; data: Buffer }[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const crc = crc32(file.data);
    const size = file.data.length;

    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // file names in UTF-8
    head.writeUInt16LE(0, 8); // stored, no compression
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(0, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(size, 18);
    head.writeUInt32LE(size, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    head.writeUInt16LE(0, 28);

    local.push(head, nameBuf, file.data);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(size, 20);
    dir.writeUInt32LE(size, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);

    central.push(dir, nameBuf);
    offset += head.length + nameBuf.length + size;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...local, centralBuf, end]);
}

/** Raw (unproxied) page URLs for one chapter, from any of the manga sources. */
async function chapterRawPages(chapterId: string): Promise<string[]> {
  if (chapterId.startsWith('pill:')) {
    return (await pillPages(chapterId.slice(5))).map(unproxyImgUrl).filter(Boolean);
  }
  if (chapterId.startsWith('atsu:')) {
    const [, mangaId, ...rest] = chapterId.split(':');
    return (await atsuPages(mangaId, rest.join(':'))).map(unproxyImgUrl).filter(Boolean);
  }
  const data = await fetchJson(
    `${MANGADEX_BASE}/at-home/server/${encodeURIComponent(chapterId)}`,
    undefined,
    12000
  );
  if (!data?.baseUrl || !data?.chapter?.hash) return [];
  const files: string[] = data.chapter.dataSaver?.length ? data.chapter.dataSaver : data.chapter.data || [];
  const folder = data.chapter.dataSaver?.length ? 'data-saver' : 'data';
  return files.map((file) => `${data.baseUrl}/${folder}/${data.chapter.hash}/${file}`);
}

async function downloadChapterZip(chapterId: string): Promise<Buffer | null> {
  const urls = await chapterRawPages(chapterId);
  if (urls.length === 0) return null;

  const files: { name: string; data: Buffer }[] = [];
  let index = 0;

  // Small batches keep the source CDN happy.
  const worker = async () => {
    while (index < urls.length) {
      const i = index++;
      const url = urls[i];
      try {
        const response = await fetch(url, {
          headers: { 'User-Agent': PROBE_UA, Referer: new URL(url).origin + '/' },
        });
        if (!response.ok) continue;
        const data = Buffer.from(await response.arrayBuffer());
        if (data.length === 0) continue;
        const ext = (url.split('?')[0].match(/\.(jpe?g|png|webp|gif)$/i)?.[1] || 'jpg').toLowerCase();
        files.push({ name: `${String(i + 1).padStart(3, '0')}.${ext}`, data });
      } catch {
        // Skip a page that will not load.
      }
    }
  };

  await Promise.all([worker(), worker(), worker(), worker()]);
  if (files.length === 0) return null;
  files.sort((a, b) => a.name.localeCompare(b.name));
  return buildZip(files);
}

// ============================================================================
// NORMALIZERS
// ============================================================================

function normalizeTMDBItem(
  item: any,
  forcedCategory?: 'movies' | 'series' | 'kdrama' | 'anime' | 'india'
) {
  const isMovie = forcedCategory === 'movies' || item.media_type === 'movie' || Boolean(item.title && !item.name);
  const originCountry: string[] = item.origin_country || [];
  const genreIds: number[] = item.genre_ids || (item.genres || []).map((g: any) => g.id);

  // Indian titles keep the movie / series kind, so sources and filters still work.
  let category: 'movies' | 'series' | 'kdrama' | 'anime' =
    forcedCategory === 'india'
      ? isMovie
        ? 'movies'
        : 'series'
      : forcedCategory || (isMovie ? 'movies' : 'series');
  if (!forcedCategory && !isMovie) {
    if (genreIds.includes(16) && item.original_language === 'ja') {
      category = 'anime';
    } else if (
      !genreIds.includes(16) &&
      (originCountry.some((c) => ['KR', 'CN', 'TW', 'TH'].includes(c)) ||
        ['ko', 'th', 'zh'].includes(item.original_language))
    ) {
      category = 'kdrama';
    }
  }

  const genres = item.genres
    ? item.genres.map((g: any) => g.name).filter(Boolean)
    : genreIds.map((id: number) => TMDB_GENRE_MAP[id]).filter(Boolean);

  const releaseDate = item.release_date || item.first_air_date || '';
  const year = releaseDate ? releaseDate.slice(0, 4) : '';
  const score = typeof item.vote_average === 'number' && item.vote_average > 0
    ? Number(item.vote_average.toFixed(1))
    : null;

  return {
    id: `tmdb-${isMovie ? 'movie' : 'tv'}-${item.id}`,
    source: isMovie ? 'tmdb-movie' : 'tmdb-tv',
    sourceId: String(item.id),
    tmdbId: item.id,
    title: item.title || item.name || 'Untitled',
    originalTitle: item.original_title || item.original_name || '',
    category,
    type: isMovie ? 'movie' : 'tv',
    poster: item.poster_path ? `${TMDB_IMG_W500}${item.poster_path}` : '',
    backdrop: item.backdrop_path ? `${TMDB_IMG_ORIG}${item.backdrop_path}` : '',
    description: item.overview || '',
    score: score ?? 'NR',
    genres: genres.length > 0 ? genres.slice(0, 4) : [isMovie ? 'Feature Film' : 'Series'],
    year: year || '—',
    totalEpisodes: item.number_of_episodes || undefined,
    totalSeasons: item.number_of_seasons || undefined,
    popularity: item.popularity || 0,
  };
}

function normalizeAniListAnime(item: any) {
  const title = item.title?.english || item.title?.romaji || item.title?.native || 'Untitled Anime';
  const score = typeof item.averageScore === 'number' && item.averageScore > 0
    ? Number((item.averageScore / 10).toFixed(1))
    : 'NR';

  return {
    id: `anilist-anime-${item.id}`,
    source: 'anilist-anime',
    sourceId: String(item.id),
    malId: item.idMal || undefined,
    title,
    originalTitle: item.title?.native || item.title?.romaji || '',
    category: 'anime' as const,
    type: item.format === 'MOVIE' ? 'movie' as const : 'tv' as const,
    poster: item.coverImage?.extraLarge || item.coverImage?.large || '',
    backdrop: item.bannerImage || item.coverImage?.extraLarge || '',
    description: stripHtml(item.description),
    score,
    genres: (item.genres || []).slice(0, 4),
    year: item.seasonYear || item.startDate?.year || '—',
    totalEpisodes: item.episodes || item.nextAiringEpisode?.episode - 1 || 12,
    status: item.status || '',
    studio: item.studios?.nodes?.[0]?.name || '',
    trailerYoutubeId: item.trailer?.site === 'youtube' ? item.trailer.id : undefined,
    popularity: item.popularity || 0,
  };
}

function normalizeMangaDexItem(manga: any, kind: 'manhwa' | 'manga' = 'manhwa') {
  const attrs = manga.attributes || {};
  const titleObj = attrs.title || {};
  const altTitles: Record<string, string>[] = attrs.altTitles || [];
  const englishAlt = altTitles.find((t) => t.en)?.en;
  const title = titleObj.en || englishAlt || titleObj['ko-ro'] || Object.values(titleObj)[0] || 'Untitled Manhwa';

  const descObj = attrs.description || {};
  const description = descObj.en || Object.values(descObj)[0] || '';

  const coverRel = (manga.relationships || []).find((r: any) => r.type === 'cover_art');
  const fileName = coverRel?.attributes?.fileName;
  const rawCover = fileName ? `https://uploads.mangadex.org/covers/${manga.id}/${fileName}.512.jpg` : '';
  const poster = rawCover ? proxyImgUrl(rawCover) : '';

  const tags = (attrs.tags || [])
    .filter((t: any) => t.attributes?.group === 'genre' || t.attributes?.group === 'theme')
    .map((t: any) => t.attributes?.name?.en)
    .filter(Boolean)
    .slice(0, 4);

  const authorRel = (manga.relationships || []).find((r: any) => r.type === 'author');
  const artistRel = (manga.relationships || []).find((r: any) => r.type === 'artist');

  return {
    id: `mangadex-${kind}-${manga.id}`,
    source: (kind === 'manga' ? 'mangadex-manga' : 'mangadex-manhwa') as 'mangadex-manga' | 'mangadex-manhwa',
    sourceId: manga.id,
    mangadexId: manga.id,
    title,
    originalTitle: altTitles.find((t) => t.ko)?.ko || titleObj['ko-ro'] || '',
    category: kind,
    type: 'manga' as const,
    poster,
    backdrop: poster,
    description: String(description).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
    score: 'NR',
    genres: tags.length > 0 ? tags : [kind === 'manga' ? 'Manga' : 'Manhwa'],
    year: attrs.year || '—',
    totalChapters: attrs.lastChapter ? Number(attrs.lastChapter) || undefined : undefined,
    status: attrs.status || '',
    author: authorRel?.attributes?.name || '',
    artist: artistRel?.attributes?.name || '',
  };
}

// ============================================================================
// UPSTREAM FETCHERS
// ============================================================================

/** Filters out unreleased/unrated future TMDB entries that cannot play yet. */
function isReleasedTMDBItem(r: any, todayIso = new Date().toISOString().slice(0, 10)): boolean {
  if (!r?.poster_path) return false;
  const releaseDate: string | undefined = r.release_date || r.first_air_date;
  if (!releaseDate || releaseDate > todayIso) return false;
  return (r.vote_count || 0) > 0;
}

async function fetchTMDBMovies(page = 1) {
  const key = `tmdb-movies-${page}`;
  const hit = getCached<any[]>(key);
  if (hit) return hit;

  const url = page === 1
    ? `${TMDB_BASE}/trending/movie/week?api_key=${TMDB_API_KEY}&page=${page}`
    : `${TMDB_BASE}/movie/popular?api_key=${TMDB_API_KEY}&page=${page}`;
  const data = await fetchJson(url);
  const items = (data?.results || [])
    .filter((r: any) => isReleasedTMDBItem(r))
    .map((r: any) => normalizeTMDBItem(r, 'movies'));

  if (items.length > 0) setCached(key, items);
  return items;
}

async function fetchTMDBSeries(page = 1) {
  const key = `tmdb-series-${page}`;
  const hit = getCached<any[]>(key);
  if (hit) return hit;

  const url = page === 1
    ? `${TMDB_BASE}/trending/tv/week?api_key=${TMDB_API_KEY}&page=${page}`
    : `${TMDB_BASE}/tv/popular?api_key=${TMDB_API_KEY}&page=${page}`;
  const data = await fetchJson(url);
  const items = (data?.results || [])
    .filter((r: any) => isReleasedTMDBItem(r) && !(r.genre_ids || []).includes(16) && r.original_language !== 'ko')
    .map((r: any) => normalizeTMDBItem(r, 'series'));

  if (items.length > 0) setCached(key, items);
  return items;
}

async function fetchTMDBKDrama(page = 1) {
  const key = `tmdb-kdrama-${page}`;
  const hit = getCached<any[]>(key);
  if (hit) return hit;

  // Asian drama: Korean, Chinese, Taiwanese, Japanese and Thai productions.
  // BL / GL series come from the same countries, so they are included too.
  const url = `${TMDB_BASE}/discover/tv?api_key=${TMDB_API_KEY}&with_origin_country=KR|CN|TW|JP|TH&without_genres=16&sort_by=popularity.desc&page=${page}`;
  const data = await fetchJson(url);
  const items = (data?.results || [])
    .filter((r: any) => isReleasedTMDBItem(r))
    .map((r: any) => normalizeTMDBItem(r, 'kdrama'));

  if (items.length > 0) setCached(key, items);
  return items;
}

/** Indian films and series, optionally in one regional language. */
async function fetchTMDBIndia(page = 1, language = 'all') {
  const key = `tmdb-india-${language}-${page}`;
  const hit = getCached<any[]>(key);
  if (hit) return hit;

  const langFilter =
    language && language !== 'all' ? `&with_original_language=${encodeURIComponent(language)}` : '';
  const common = `api_key=${TMDB_API_KEY}&with_origin_country=IN${langFilter}&without_genres=16&sort_by=popularity.desc&page=${page}`;

  const [tvData, movieData] = await Promise.all([
    fetchJson(`${TMDB_BASE}/discover/tv?${common}`),
    fetchJson(`${TMDB_BASE}/discover/movie?${common}`),
  ]);

  const tv = (tvData?.results || [])
    .filter((r: any) => isReleasedTMDBItem(r))
    .map((r: any) => normalizeTMDBItem(r, 'india'));
  const movies = (movieData?.results || [])
    .filter((r: any) => isReleasedTMDBItem(r))
    .map((r: any) => normalizeTMDBItem(r, 'india'));

  const items: any[] = [];
  for (let i = 0; i < Math.max(tv.length, movies.length) && items.length < 40; i++) {
    if (movies[i]) items.push(movies[i]);
    if (tv[i]) items.push(tv[i]);
  }

  if (items.length > 0) setCached(key, items);
  return items;
}

async function fetchAniListAnime(page = 1, perPage = 20) {
  const key = `anilist-anime-${page}-${perPage}`;
  const hit = getCached<any[]>(key);
  if (hit) return hit;

  const query = `
    query ($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, sort: [TRENDING_DESC, POPULARITY_DESC], isAdult: false) {
          id
          idMal
          format
          status
          title { romaji english native }
          coverImage { extraLarge large }
          bannerImage
          description(asHtml: false)
          averageScore
          genres
          seasonYear
          startDate { year }
          episodes
          nextAiringEpisode { episode }
          popularity
          studios(isMain: true) { nodes { name } }
          trailer { id site }
        }
      }
    }
  `;

  const data = await fetchJson(ANILIST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { page, perPage } }),
  });

  const items = (data?.data?.Page?.media || [])
    .filter((m: any) => m.coverImage?.extraLarge || m.coverImage?.large)
    .map(normalizeAniListAnime);

  if (items.length > 0) setCached(key, items);
  return items;
}

async function fetchMangaDexReadable(page = 1, limit = 20, kind: 'manhwa' | 'manga' = 'manhwa') {
  const key = `mangadex-${kind}-${page}-${limit}`;
  const hit = getCached<any[]>(key);
  if (hit) return hit;

  const offset = (page - 1) * limit;
  const origin = kind === 'manga' ? 'ja' : 'ko';
  const url = `${MANGADEX_BASE}/manga?limit=${limit}&offset=${offset}&originalLanguage[]=${origin}&hasAvailableChapters=true&order[followedCount]=desc&contentRating[]=safe&contentRating[]=suggestive&includes[]=cover_art&includes[]=author&includes[]=artist`;
  const data = await fetchJson(url);

  const rawList: any[] = data?.data || [];
  // Fetch real ratings in batch from MangaDex statistics API
  const ids = rawList.map((m) => m.id);
  let statsMap: Record<string, any> = {};
  if (ids.length > 0) {
    const statQuery = ids.map((id) => `manga[]=${encodeURIComponent(id)}`).join('&');
    const statRes = await fetchJson(`${MANGADEX_BASE}/statistics/manga?${statQuery}`);
    statsMap = statRes?.statistics || {};
  }

  const items = rawList
    .map((m) => {
      const normalized = normalizeMangaDexItem(m, kind);
      const bayesian = statsMap[m.id]?.rating?.bayesian;
      if (typeof bayesian === 'number' && bayesian > 0) {
        normalized.score = bayesian.toFixed(1);
      }
      return normalized;
    })
    .filter((m) => Boolean(m.poster));

  if (items.length > 0) setCached(key, items);
  return items;
}

/** Loose title compare: equal, or one contains the other with enough letters. */
function sameTitle(a: string, b: string): boolean {
  const na = titleKey(a);
  const nb = titleKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  return short.length >= 8 && long.includes(short);
}

async function resolveTMDBForTitle(
  title: string,
  mediaType: 'tv' | 'movie' = 'tv',
  opts: { year?: number | string; requireAnimation?: boolean } = {}
) {
  const cleanTitle = title.replace(/\([^)]*\)/g, '').replace(/Season\s*\d+/gi, '').trim();
  const wantedYear = Number(opts.year) || 0;
  const key = `resolve-tmdb-${mediaType}-${cleanTitle.toLowerCase()}-${wantedYear}-${opts.requireAnimation ? 1 : 0}`;
  const hit = getCached<any>(key);
  if (hit) return hit;

  const data = await fetchJson(
    `${TMDB_BASE}/search/${mediaType}?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(cleanTitle)}&include_adult=false`
  );
  const candidates: any[] = data?.results || [];

  // Never guess: the title must match, the year must be close, and animation
  // titles must really be animation. A wrong id plays the wrong show.
  const scored = candidates
    .map((item: any) => {
      const itemTitle = item.title || item.name || '';
      const original = item.original_title || item.original_name || '';
      if (!sameTitle(itemTitle, cleanTitle) && !sameTitle(original, cleanTitle)) return null;
      const year = Number((item.release_date || item.first_air_date || '').slice(0, 4)) || 0;
      if (wantedYear && year && Math.abs(year - wantedYear) > 1) return null;
      if (opts.requireAnimation && !(item.genre_ids || []).includes(16)) return null;
      const score =
        (titleKey(itemTitle) === titleKey(cleanTitle) ? 4 : 0) +
        (original && titleKey(original) === titleKey(cleanTitle) ? 2 : 0) +
        (wantedYear && year === wantedYear ? 3 : wantedYear ? 0 : 1) +
        (item.vote_count || 0) / 100000;
      return { item, score };
    })
    .filter(Boolean) as Array<{ item: any; score: number }>;

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.item;

  const result = best
    ? {
        tmdbId: best.id,
        matchedTitle: best.title || best.name || '',
        type: mediaType === 'movie' ? 'movie' : 'tv',
        backdrop: best.backdrop_path ? `${TMDB_IMG_ORIG}${best.backdrop_path}` : '',
      }
    : null;

  if (result) setCached(key, result, 30 * 60 * 1000);
  return result;
}

/**
 * The bare series name of an anime sequel or arc:
 * "Tokyo Revengers: War of the Three Titans Arc" -> "Tokyo Revengers",
 * "The Apothecary Diaries Season 3" -> "The Apothecary Diaries".
 */
function animeBaseTitle(title: string): string {
  const cleaned = title
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(final\s+season|season\s*\d+|part\s*\d+|\d+(st|nd|rd|th)\s+season)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const colon = cleaned.indexOf(':');
  return (colon > 0 ? cleaned.slice(0, colon) : cleaned).trim();
}

interface AnimeTmdbMapping {
  tmdbId: number;
  matchedTitle: string;
  /** TMDB season that holds this arc. */
  season: number;
  /** Episodes to add: arc episode 1 sits at TMDB episode episodeBase + 1. */
  episodeBase: number;
  episodeCount: number;
}

/**
 * Find the TMDB series for an anime. A sequel or arc usually is not its own
 * TMDB entry, so when the exact title fails the bare series name is searched
 * and the year is ignored. Animation is still required, so a wrong show cannot
 * match.
 */
async function resolveAnimeSeries(
  title: string,
  mediaType: 'tv' | 'movie',
  year: number | string | undefined
): Promise<{ tmdbId: number; matchedTitle: string } | null> {
  const key = `anime-series-${mediaType}-${titleKey(title)}-${Number(year) || 0}`;
  const hit = getCached<{ tmdbId: number; matchedTitle: string }>(key);
  if (hit) return hit;

  const exact = await resolveTMDBForTitle(title, mediaType, {
    year,
    requireAnimation: mediaType === 'tv',
  });
  if (exact?.tmdbId) {
    const result = { tmdbId: exact.tmdbId, matchedTitle: exact.matchedTitle };
    setCached(key, result, 30 * 60 * 1000);
    return result;
  }

  const base = animeBaseTitle(title);
  if (!base || titleKey(base).length < 6) return null;

  const data = await fetchJson(
    `${TMDB_BASE}/search/${mediaType}?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(base)}&include_adult=false`
  );
  const candidates: any[] = (data?.results || []).filter((item: any) => {
    const names = [item.title, item.name, item.original_title, item.original_name].filter(Boolean);
    if (!names.some((name: string) => sameTitle(name, base))) return false;
    if (mediaType === 'tv' && !(item.genre_ids || []).includes(16)) return false;
    return true;
  });
  candidates.sort((a: any, b: any) => (b.vote_count || 0) - (a.vote_count || 0));
  const best = candidates[0];
  if (!best) return null;

  const result = { tmdbId: best.id, matchedTitle: best.title || best.name || base };
  setCached(key, result, 30 * 60 * 1000);
  return result;
}

/**
 * Map an anime arc onto a TMDB season and episode range, so the universal
 * players open the right episode. Arc episode 1 becomes TMDB episode
 * episodeBase + 1.
 */
async function resolveAnimeTmdbMapping(
  title: string,
  mediaType: 'tv' | 'movie',
  year: number | string | undefined,
  startDate: { year?: number; month?: number; day?: number } | null | undefined,
  totalEpisodes?: number
): Promise<AnimeTmdbMapping | null> {
  const startYear = Number(year) || Number(startDate?.year) || 0;
  const series = await resolveAnimeSeries(title, mediaType, startYear || undefined);
  if (!series) return null;
  if (mediaType === 'movie') {
    return { tmdbId: series.tmdbId, matchedTitle: series.matchedTitle, season: 0, episodeBase: 0, episodeCount: 1 };
  }

  const cacheKey = `anime-map-${series.tmdbId}-${startYear}-${startDate?.month || 0}-${startDate?.day || 0}-${totalEpisodes || 0}`;
  const hit = getCached<AnimeTmdbMapping>(cacheKey);
  if (hit) return hit;

  const show = await fetchJson(`${TMDB_BASE}/tv/${series.tmdbId}?api_key=${TMDB_API_KEY}`);
  const seasons: any[] = (show?.seasons || []).filter((s: any) => s.season_number > 0).slice(0, 8);
  let best: { season: number; first: any; score: number } | null = null;

  for (const season of seasons) {
    const epData = await fetchJson(
      `${TMDB_BASE}/tv/${series.tmdbId}/season/${season.season_number}?api_key=${TMDB_API_KEY}`
    );
    const episodes: any[] = epData?.episodes || [];
    // Only episodes that aired in the anime's year can belong to this arc.
    const inYear = episodes.filter((e: any) => startYear && Number((e.air_date || '').slice(0, 4)) === startYear);
    if (inYear.length === 0) continue;

    let first = inYear[0];
    if (startDate?.month) {
      const wanted = Date.UTC(startYear, startDate.month - 1, startDate.day || 1);
      const after = episodes.filter((e: any) => e.air_date && Date.parse(e.air_date) >= wanted - 7 * 86400000);
      if (after.length > 0) first = after[0];
    }

    const score = Math.abs(inYear.length - (totalEpisodes || inYear.length));
    if (!best || score < best.score) best = { season: season.season_number, first, score };
  }

  const mapping: AnimeTmdbMapping = best
    ? {
        tmdbId: series.tmdbId,
        matchedTitle: series.matchedTitle,
        season: best.season,
        episodeBase: Math.max(0, (Number(best.first.episode_number) || 1) - 1),
        episodeCount: totalEpisodes || 12,
      }
    : {
        tmdbId: series.tmdbId,
        matchedTitle: series.matchedTitle,
        season: 1,
        episodeBase: 0,
        episodeCount: totalEpisodes || 12,
      };
  setCached(cacheKey, mapping, 30 * 60 * 1000);
  return mapping;
}

// ============================================================================
// EXPRESS SERVER & ROUTES
// ============================================================================

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // The app is often embedded in a cross-origin or sandboxed frame (preview
  // panels, AI Studio). Allow those frames to load the scripts, images and API
  // responses. Without this the browser blocks the module scripts with a CORS
  // error and the page stays blank.
  app.use((req: Request, res: Response, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // JSON goes out compressed when the browser accepts it: less data, faster.
  app.use((req: Request, res: Response, next) => {
    const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    const json = res.json.bind(res);
    res.json = ((body: any) => {
      if (!acceptsGzip || req.method === 'HEAD') return json(body);
      let raw: string;
      try {
        raw = JSON.stringify(body);
      } catch {
        return json(body);
      }
      const buf = Buffer.from(raw, 'utf8');
      if (buf.length < 1024) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.send(buf);
      }
      gzip(buf, (err, packed) => {
        if (err) {
          json(body);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(packed.length));
        res.end(packed);
      });
      return res;
    }) as typeof res.json;
    next();
  });

  // The browser may keep API answers for a short time, so a page that comes
  // back is drawn at once and the network fills in the rest. Live sync,
  // update status, and device/health endpoints are always fetched fresh.
  app.use((req: Request, res: Response, next) => {
    if (req.method === 'GET' && req.path.startsWith('/api/') && req.path !== '/api/img') {
      if (
        req.path.startsWith('/api/sync') ||
        req.path.startsWith('/api/local-state') ||
        req.path.startsWith('/api/update') ||
        req.path === '/api/health' ||
        req.path === '/api/network-info'
      ) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      } else {
        res.setHeader('Cache-Control', 'private, max-age=20, stale-while-revalidate=180');
      }
    } else if (!req.path.startsWith('/api/')) {
      res.setHeader('Permissions-Policy', 'fullscreen=*');
    }
    next();
  });

  // 1. Live Catalog Route
  app.get('/api/catalog', async (req: Request, res: Response) => {
    const category = String(req.query.category || 'all').toLowerCase();
    const page = Math.max(1, Number(req.query.page) || 1);

    try {
      if (category === 'movies') {
        const items = await fetchTMDBMovies(page);
        return res.json({ items, page, category });
      }
      if (category === 'series') {
        const items = await fetchTMDBSeries(page);
        return res.json({ items, page, category });
      }
      if (category === 'kdrama') {
        const items = await fetchTMDBKDrama(page);
        return res.json({ items, page, category });
      }
      if (category === 'india') {
        const language = String(req.query.language || 'all').toLowerCase();
        const items = await fetchTMDBIndia(page, language);
        return res.json({ items, page, category, language });
      }
      if (category === 'anime') {
        const items = await fetchAniListAnime(page, 20);
        return res.json({ items, page, category });
      }
      if (category === 'manhwa') {
        const items = await fetchMangaDexReadable(page, 20, 'manhwa');
        return res.json({ items, page, category });
      }
      if (category === 'manga') {
        const items = await fetchMangaDexReadable(page, 20, 'manga');
        return res.json({ items, page, category });
      }

      // 'all' -> balanced blend across every category
      const [movies, series, anime, manhwa, manga, kdrama] = await Promise.all([
        fetchTMDBMovies(page),
        fetchTMDBSeries(page),
        fetchAniListAnime(page, 12),
        fetchMangaDexReadable(page, 12, 'manhwa'),
        fetchMangaDexReadable(page, 12, 'manga'),
        fetchTMDBKDrama(page),
      ]);

      // Interleave so Discover grid showcases every category cleanly
      const blended: any[] = [];
      const maxLen = Math.max(movies.length, series.length, anime.length, manhwa.length, manga.length, kdrama.length);
      for (let i = 0; i < maxLen && blended.length < 40; i++) {
        if (movies[i]) blended.push(movies[i]);
        if (anime[i]) blended.push(anime[i]);
        if (series[i]) blended.push(series[i]);
        if (manhwa[i]) blended.push(manhwa[i]);
        if (manga[i]) blended.push(manga[i]);
        if (kdrama[i]) blended.push(kdrama[i]);
      }

      return res.json({
        items: blended,
        sections: {
          movies: movies.slice(0, 12),
          series: series.slice(0, 12),
          anime: anime.slice(0, 12),
          manhwa: manhwa.slice(0, 12),
          manga: manga.slice(0, 12),
          kdrama: kdrama.slice(0, 12),
        },
        page,
        category: 'all',
      });
    } catch (err) {
      console.error('[API /catalog] Error:', err);
      return res.status(500).json({ error: 'Failed to load catalog', items: [] });
    }
  });

  // 2. Multi-Source Live Search Route
  app.get('/api/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const category = String(req.query.category || 'all').toLowerCase();
    if (!q) return res.json({ items: [] });

    const cacheKey = `search-${category}-${q.toLowerCase()}`;
    const hit = getCached<any[]>(cacheKey);
    if (hit) return res.json({ items: hit });

    try {
      const tasks: Promise<any[]>[] = [];

      if (
        category === 'all' ||
        category === 'movies' ||
        category === 'series' ||
        category === 'kdrama' ||
        category === 'india'
      ) {
        tasks.push(
          fetchJson(`${TMDB_BASE}/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(q)}&include_adult=false`)
            .then((d) =>
              (d?.results || [])
                .filter((r: any) => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path)
                .slice(0, 12)
                .map((r: any) => normalizeTMDBItem(r))
                // India search keeps every film and series from TMDB.
                .filter((item: any) => category === 'all' || category === 'india' || item.category === category)
            )
        );
      }

      if (category === 'all' || category === 'anime') {
        const aniQuery = `
          query ($search: String) {
            Page(page: 1, perPage: 10) {
              media(type: ANIME, search: $search, isAdult: false, sort: POPULARITY_DESC) {
                id idMal format status
                title { romaji english native }
                coverImage { extraLarge large }
                bannerImage
                description(asHtml: false)
                averageScore genres seasonYear startDate { year }
                episodes popularity
                studios(isMain: true) { nodes { name } }
                trailer { id site }
              }
            }
          }
        `;
        tasks.push(
          fetchJson(ANILIST_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: aniQuery, variables: { search: q } }),
          }).then((d) => (d?.data?.Page?.media || []).map(normalizeAniListAnime))
        );
      }

      if (category === 'all' || category === 'manhwa' || category === 'manga') {
        tasks.push(
          fetchJson(
            `${MANGADEX_BASE}/manga?title=${encodeURIComponent(q)}&limit=20&availableTranslatedLanguage[]=en&contentRating[]=safe&contentRating[]=suggestive&includes[]=cover_art&includes[]=author&includes[]=artist&order[relevance]=desc`
          ).then((d) =>
            (d?.data || [])
              .map((m: any) => normalizeMangaDexItem(m, m.attributes?.originalLanguage === 'ja' ? 'manga' : 'manhwa'))
              .filter((m: any) => Boolean(m.poster) && (category === 'all' || m.category === category))
          )
        );
      }

      const groups = await Promise.all(tasks);
      // Closest title first, so an exact hit cannot sit under lookalikes.
      const qKey = titleKey(q);
      const relevance = (title: string) => {
        const t = titleKey(title || '');
        if (!t) return 4;
        if (t === qKey) return 0;
        if (t.startsWith(qKey)) return 1;
        if (t.includes(qKey)) return 2;
        return 3;
      };
      const merged = groups.flat().sort((a, b) => relevance(a.title) - relevance(b.title));

      // Deduplicate by normalized title + category
      const seen = new Set<string>();
      const unique = merged.filter((item) => {
        const k = `${item.category}:${item.title.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });

      setCached(cacheKey, unique, 3 * 60 * 1000);
      return res.json({ items: unique });
    } catch (err) {
      console.error('[API /search] Error:', err);
      return res.status(500).json({ error: 'Search failed', items: [] });
    }
  });

  // 3. Full Details + Real Cast + Seasons + Trailers + Recommendations
  app.get('/api/details/:source/:id', async (req: Request, res: Response) => {
    const { source, id } = req.params;
    const cacheKey = `details-${source}-${id}`;
    const hit = getCached<any>(cacheKey);
    if (hit) return res.json(hit);

    try {
      if (source === 'tmdb-movie' || source === 'tmdb-tv') {
        const tmdbType = source === 'tmdb-movie' ? 'movie' : 'tv';
        const data = await fetchJson(
          `${TMDB_BASE}/${tmdbType}/${encodeURIComponent(id)}?api_key=${TMDB_API_KEY}&append_to_response=credits,videos,recommendations`
        );
        if (!data) return res.status(404).json({ error: 'Title not found' });

        const base = normalizeTMDBItem(data, tmdbType === 'movie' ? 'movies' : undefined);
        const cast = (data.credits?.cast || []).slice(0, 14).map((c: any) => ({
          id: String(c.id),
          name: c.name,
          character: c.character || '',
          image: c.profile_path ? `${TMDB_IMG_W185}${c.profile_path}` : '',
          role: c.known_for_department || 'Acting',
        }));

        const directors = (data.credits?.crew || [])
          .filter((c: any) => c.job === 'Director' || c.job === 'Creator')
          .map((c: any) => c.name);
        const creators = (data.created_by || []).map((c: any) => c.name);

        const trailer = (data.videos?.results || []).find(
          (v: any) => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser')
        );

        const seasons = (data.seasons || [])
          .filter((s: any) => s.season_number > 0)
          .map((s: any) => ({
            seasonNumber: s.season_number,
            name: s.name || `Season ${s.season_number}`,
            episodeCount: s.episode_count || 1,
            airDate: s.air_date || '',
            poster: s.poster_path ? `${TMDB_IMG_W500}${s.poster_path}` : '',
          }));

        const recommendations = (data.recommendations?.results || [])
          .filter((r: any) => r.poster_path)
          .slice(0, 8)
          .map((r: any) => normalizeTMDBItem(r));

        const payload = {
          ...base,
          tagline: data.tagline || '',
          status: data.status || '',
          runtime: data.runtime || data.episode_run_time?.[0] || undefined,
          voteCount: data.vote_count || 0,
          directorOrCreator: [...new Set([...directors, ...creators])].slice(0, 3).join(', '),
          cast,
          seasons,
          trailerYoutubeId: trailer?.key || undefined,
          recommendations,
        };

        setCached(cacheKey, payload, 15 * 60 * 1000);
        return res.json(payload);
      }

      if (source === 'anilist-anime') {
        const aniQuery = `
          query ($id: Int) {
            Media(id: $id, type: ANIME) {
              id idMal format status duration
              title { romaji english native }
              coverImage { extraLarge large }
              bannerImage
              description(asHtml: false)
              averageScore meanScore popularity
              genres season seasonYear
              startDate { year month day }
              episodes
              nextAiringEpisode { episode }
              studios(isMain: true) { nodes { name } }
              trailer { id site }
              characters(sort: [ROLE, RELEVANCE], perPage: 12) {
                edges {
                  role
                  node {
                    id
                    name { full }
                    image { large medium }
                  }
                  voiceActors(language: JAPANESE, sort: RELEVANCE) {
                    id
                    name { full }
                    image { large medium }
                  }
                }
              }
              recommendations(perPage: 8, sort: RATING_DESC) {
                nodes {
                  mediaRecommendation {
                    id idMal format status
                    title { romaji english native }
                    coverImage { extraLarge large }
                    bannerImage
                    description(asHtml: false)
                    averageScore genres seasonYear startDate { year }
                    episodes popularity
                    studios(isMain: true) { nodes { name } }
                  }
                }
              }
            }
          }
        `;

        const data = await fetchJson(ANILIST_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: aniQuery, variables: { id: Number(id) } }),
        });

        const m = data?.data?.Media;
        if (!m) return res.status(404).json({ error: 'Anime not found' });

        const base = normalizeAniListAnime(m);
        // A sequel or arc is its own AniList entry but not its own TMDB entry.
        // Map it to the TMDB season and episode range it really lives in.
        const tmdbMapping = await resolveAnimeTmdbMapping(
          m.title?.english || m.title?.romaji || base.title,
          m.format === 'MOVIE' ? 'movie' : 'tv',
          m.seasonYear || m.startDate?.year,
          m.startDate,
          base.totalEpisodes
        );

        const cast = (m.characters?.edges || []).map((edge: any) => {
          const va = edge.voiceActors?.[0];
          return {
            id: String(edge.node?.id || ''),
            name: va?.name?.full || edge.node?.name?.full || 'Unknown',
            character: edge.node?.name?.full || '',
            image: edge.node?.image?.large || edge.node?.image?.medium || '',
            vaImage: va?.image?.large || va?.image?.medium || '',
            role: edge.role === 'MAIN' ? 'Main' : 'Supporting',
          };
        });

        const recommendations = (m.recommendations?.nodes || [])
          .map((n: any) => n.mediaRecommendation)
          .filter((r: any) => r && (r.coverImage?.extraLarge || r.coverImage?.large))
          .map(normalizeAniListAnime);

        const payload = {
          ...base,
          tmdbId: tmdbMapping?.tmdbId,
          tmdbSeason: tmdbMapping?.season,
          episodeBase: tmdbMapping?.episodeBase,
          backdrop: base.backdrop || base.poster,
          runtime: m.duration || 24,
          directorOrCreator: base.studio,
          cast,
          seasons: [
            {
              seasonNumber: 1,
              name: 'Season 1',
              episodeCount: base.totalEpisodes || 12,
              airDate: String(base.year),
            },
          ],
          recommendations,
        };

        setCached(cacheKey, payload, 15 * 60 * 1000);
        return res.json(payload);
      }

      if (source === 'mangadex-manhwa' || source === 'mangadex-manga') {
        const kind: 'manhwa' | 'manga' = source === 'mangadex-manga' ? 'manga' : 'manhwa';
        const [mangaRes, feedRes, statsRes] = await Promise.all([
          fetchJson(`${MANGADEX_BASE}/manga/${encodeURIComponent(id)}?includes[]=cover_art&includes[]=author&includes[]=artist`),
          // No language filter: a chapter hosted in any language still reads in-site.
          fetchJson(
            `${MANGADEX_BASE}/manga/${encodeURIComponent(id)}/feed?limit=500&order[chapter]=asc&includes[]=scanlation_group&contentRating[]=safe&contentRating[]=suggestive`
          ),
          fetchJson(`${MANGADEX_BASE}/statistics/manga/${encodeURIComponent(id)}`),
        ]);

        const manga = mangaRes?.data;
        if (!manga) return res.status(404).json({ error: 'Manhwa not found' });

        const base = normalizeMangaDexItem(manga, kind);
        const bayesian = statsRes?.statistics?.[id]?.rating?.bayesian;
        if (typeof bayesian === 'number' && bayesian > 0) {
          base.score = bayesian.toFixed(1);
        }

        // Deduplicate by chapter number. A hosted chapter (pages > 0, no
        // externalUrl) always wins, then English, so the reader stays in-site.
        const rawChapters: any[] = feedRes?.data || [];
        const languageRank = (lang: string) => {
          if (lang === 'en') return 0;
          if (['es', 'es-la', 'pt', 'pt-br'].includes(lang)) return 1;
          if (['fr', 'de', 'it', 'id', 'ru', 'tr', 'vi', 'ar', 'uk', 'pl'].includes(lang)) return 2;
          // Machine / constructed translations last.
          if (['la', 'eo', 'tl'].includes(lang)) return 4;
          return 3;
        };
        const chapterMap = new Map<string, any>();
        for (const ch of rawChapters) {
          const chNum = ch.attributes?.chapter || '0';
          const pages = ch.attributes?.pages || 0;
          const externalUrl = ch.attributes?.externalUrl || null;
          const language = ch.attributes?.translatedLanguage || '';
          const groupRel = (ch.relationships || []).find((r: any) => r.type === 'scanlation_group');
          const entry = {
            id: ch.id,
            chapter: chNum,
            title: ch.attributes?.title || `Chapter ${chNum}`,
            pages,
            externalUrl,
            language: language.toUpperCase(),
            scanlationGroup: groupRel?.attributes?.name || 'Community',
            publishAt: ch.attributes?.publishAt || '',
          };

          const rank = (c: any) => (c.pages > 0 && !c.externalUrl ? 0 : 10) + languageRank(c.language.toLowerCase());
          const existing = chapterMap.get(chNum);
          if (!existing || rank(entry) < rank(existing)) {
            chapterMap.set(chNum, entry);
          }
        }

        const chapters = Array.from(chapterMap.values()).sort(
          (a, b) => (parseFloat(a.chapter) || 0) - (parseFloat(b.chapter) || 0)
        );
        let readableChapters = chapters.filter((c) => c.pages > 0 && !c.externalUrl);
        let pageSource = readableChapters.length > 0 ? 'MangaDex' : '';
        let pageSourceTitle = pageSource ? base.title : '';

        // Extra sources, like extra Mihon extensions. MangaDex drops scanned
        // pages for licensed titles (Solo Leveling keeps only 25 of ~180), so
        // always compare: the source with the most chapters wins. Atsumaru
        // covers manga + manhwa; MangaPill is the last manga fallback.
        const altTitles: any[] = manga.attributes?.altTitles || [];
        const candidates = Array.from(
          new Set(
            [
              base.title,
              base.originalTitle,
              ...altTitles.flatMap((entry) => Object.values(entry || {}) as string[]),
            ].filter((value): value is string => typeof value === 'string' && value.trim().length > 2)
          )
        );

        // Always compare. MangaDex "lastChapter" is unreliable (Lookism
        // reports 25 of 600+), so a count check is not enough. The first few
        // titles run at the same time, so the page does not wait in a queue.
        {
          const primary = candidates.slice(0, 4);
          const atsuResults = await Promise.all(
            primary.map(async (candidate) => {
              const hit = await atsuSearch(candidate);
              if (!hit) return null;
              return { title: hit.title, list: await atsuChapters(hit.id) };
            })
          );
          for (const found of atsuResults) {
            if (found && found.list.length > readableChapters.length) {
              readableChapters = found.list;
              pageSource = 'Atsumaru';
              pageSourceTitle = found.title;
            }
          }

          if (readableChapters.length < 5) {
            const pillResults = await Promise.all(
              primary.map(async (candidate) => {
                const pill = await searchPill(candidate);
                if (!pill) return null;
                return { title: pill.title, list: await pillChapters(pill.id, pill.slug) };
              })
            );
            for (const found of pillResults) {
              if (found && found.list.length > readableChapters.length) {
                readableChapters = found.list;
                pageSource = 'MangaPill';
                pageSourceTitle = found.title;
              }
            }
          }
        }

        // Also query AniList for character art/cast of this Manhwa!
        let cast: any[] = [];
        try {
          const aniMangaQuery = `
            query ($search: String) {
              Media(search: $search, type: MANGA) {
                bannerImage
                characters(sort: [ROLE, RELEVANCE], perPage: 10) {
                  edges {
                    role
                    node {
                      id
                      name { full }
                      image { large medium }
                    }
                  }
                }
              }
            }
          `;
          const aniRes = await fetchJson(ANILIST_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: aniMangaQuery, variables: { search: base.title } }),
          }, 4000);
          const aniMedia = aniRes?.data?.Media;
          if (aniMedia?.bannerImage) {
            base.backdrop = aniMedia.bannerImage;
          }
          if (aniMedia?.characters?.edges) {
            cast = aniMedia.characters.edges.map((e: any) => ({
              id: String(e.node?.id || ''),
              name: e.node?.name?.full || '',
              character: e.role === 'MAIN' ? 'Main Character' : 'Supporting Character',
              image: e.node?.image?.large || e.node?.image?.medium || '',
              role: e.role === 'MAIN' ? 'Main' : 'Supporting',
            }));
          }
        } catch {
          // Non-critical enrichment
        }

        const payload = {
          ...base,
          totalChapters: Math.max(base.totalChapters || 0, readableChapters.length) || 1,
          directorOrCreator: [base.author, base.artist].filter(Boolean).join(' · '),
          cast,
          chapters: readableChapters,
          hasInSitePages: readableChapters.length > 0,
          pageSource,
          pageSourceTitle,
        };

        setCached(cacheKey, payload, 15 * 60 * 1000);
        return res.json(payload);
      }

      return res.status(400).json({ error: 'Unsupported media source' });
    } catch (err) {
      console.error('[API /details] Error:', err);
      return res.status(500).json({ error: 'Failed to load details' });
    }
  });

  // 4. MangaDex Chapter Pages for In-Site Webtoon Reader
  app.get('/api/manhwa/pages/:chapterId', async (req: Request, res: Response) => {
    const { chapterId } = req.params;
    const cacheKey = `md-pages-${chapterId}`;
    const hit = getCached<any>(cacheKey);
    if (hit) return res.json(hit);

    if (chapterId.startsWith('pill:')) {
      const pages = await pillPages(chapterId.slice(5));
      const payload = { chapterId, pages };
      if (pages.length > 0) setCached(cacheKey, payload, 10 * 60 * 1000);
      return res.json(payload);
    }

    if (chapterId.startsWith('atsu:')) {
      const [, mangaId, ...rest] = chapterId.split(':');
      const pages = await atsuPages(mangaId, rest.join(':'));
      const payload = { chapterId, pages };
      if (pages.length > 0) setCached(cacheKey, payload, 10 * 60 * 1000);
      return res.json(payload);
    }

    const data = await fetchJson(`${MANGADEX_BASE}/at-home/server/${encodeURIComponent(chapterId)}`, undefined, 10000);
    if (!data || !data.baseUrl || !data.chapter?.hash) {
      return res.status(404).json({ error: 'Chapter pages unavailable', pages: [] });
    }

    const baseUrl = data.baseUrl;
    const hash = data.chapter.hash;
    // Prefer dataSaver for crisp fast loading, fallback to full data
    const files: string[] = data.chapter.dataSaver?.length ? data.chapter.dataSaver : data.chapter.data || [];
    const qualityFolder = data.chapter.dataSaver?.length ? 'data-saver' : 'data';

    const pages = files.map((file: string) =>
      proxyImgUrl(`${baseUrl}/${qualityFolder}/${hash}/${file}`)
    );

    const payload = { chapterId, pages };
    setCached(cacheKey, payload, 10 * 60 * 1000);
    return res.json(payload);
  });

  // 4b. Save one chapter as a .zip of its pages
  app.get('/api/manhwa/download/:chapterId', async (req: Request, res: Response) => {
    const chapterId = String(req.params.chapterId || '');
    if (!chapterId) return res.status(400).json({ error: 'Missing chapter' });
    try {
      const zip = await downloadChapterZip(chapterId);
      if (!zip) return res.status(404).json({ error: 'No pages to save for this chapter' });

      const safeTitle =
        String(req.query.title || 'chapter')
          .replace(/[^\w .-]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60) || 'chapter';
      const safeChapter = String(req.query.chapter || '').replace(/[^\w.-]+/g, '').slice(0, 12);
      const fileName = `${safeTitle}${safeChapter ? ` Ch ${safeChapter}` : ''}.zip`;

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(zip.length));
      return res.send(zip);
    } catch (err) {
      console.error('[API /manhwa/download] Error:', err);
      return res.status(500).json({ error: 'Could not build the download' });
    }
  });

  // 4c. Library sync between people & local devices: durable, power-safe, multi-user storage
  const isWritableDir = (dir: string): boolean => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, `.probe.${process.pid}.${Date.now()}`);
      fs.writeFileSync(probe, '1', 'utf8');
      fs.unlinkSync(probe);
      return true;
    } catch {
      return false;
    }
  };

  const resolvePersistentDataDir = (): string => {
    const candidates: string[] = [];
    if (process.env.ECLIPSE_DATA_DIR) candidates.push(process.env.ECLIPSE_DATA_DIR);
    if (process.platform === 'win32') {
      candidates.push(path.join(process.env.ProgramData || 'C:\\ProgramData', 'EclipseStream'));
    } else if (process.env.XDG_DATA_HOME) {
      candidates.push(path.join(process.env.XDG_DATA_HOME, 'eclipse-stream'));
    } else {
      candidates.push(path.join(os.homedir(), '.local', 'share', 'eclipse-stream'));
    }
    candidates.push(path.join(os.homedir(), '.eclipse-stream-data'));
    for (const candidate of candidates) {
      if (isWritableDir(candidate)) return candidate;
    }
    return path.join(os.tmpdir(), 'eclipse-stream-data');
  };

  const dataDir = resolvePersistentDataDir();
  const syncDir = path.join(dataDir, 'sync');
  fs.mkdirSync(syncDir, { recursive: true });

  // Migrate any legacy sync files from TEMP so existing sync codes survive upgrades
  const legacySyncDir = path.join(process.env.TEMP || '/tmp', 'eclipse-stream-sync');
  try {
    if (legacySyncDir !== syncDir && fs.existsSync(legacySyncDir)) {
      for (const file of fs.readdirSync(legacySyncDir)) {
        if (!file.endsWith('.json')) continue;
        const dst = path.join(syncDir, file);
        if (!fs.existsSync(dst)) {
          fs.copyFileSync(path.join(legacySyncDir, file), dst);
        }
      }
    }
  } catch {}

  const atomicWriteJson = (filePath: string, payload: unknown): void => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, filePath);
  };

  const SYNC_CODE_PATTERN = /^[a-z0-9-]{4,32}$/;

  interface SyncMember {
    id: string;
    name: string;
    hours: number;
    episodes: number;
    chapters: number;
    completed: number;
    updatedAt: string;
  }

  const mergeSyncItems = (base: any[], incoming: any[]): any[] => {
    const map = new Map<string, any>();
    for (const item of [...base, ...incoming]) {
      if (!item?.mediaId || !item?.media) continue;
      const prev = map.get(item.mediaId);
      if (!prev) {
        map.set(item.mediaId, item);
        continue;
      }
      const prevTime = Date.parse(prev.lastWatched || '') || 0;
      const nextTime = Date.parse(item.lastWatched || '') || 0;
      if (nextTime >= prevTime) map.set(item.mediaId, item);
    }
    return [...map.values()]
      .sort((a, b) => (Date.parse(b.lastWatched || '') || 0) - (Date.parse(a.lastWatched || '') || 0))
      .slice(0, 500);
  };

  const readSync = (
    code: string
  ): { items: any[]; members: Record<string, SyncMember>; updatedAt: string | null } => {
    let items: any[] = [];
    const members: Record<string, SyncMember> = {};
    let latestUpdatedAt: string | null = null;
    let latestTime = 0;

    try {
      const prefix = `${code}--`;
      const exactFile = `${code}.json`;
      const files = fs
        .readdirSync(syncDir)
        .filter((f) => f === exactFile || (f.startsWith(prefix) && f.endsWith('.json')));

      for (const file of files) {
        try {
          const raw = fs.readFileSync(path.join(syncDir, file), 'utf8');
          const data = JSON.parse(raw);
          if (Array.isArray(data?.items)) {
            items = mergeSyncItems(items, data.items);
          }
          if (data?.members && typeof data.members === 'object') {
            for (const [id, m] of Object.entries(data.members as Record<string, SyncMember>)) {
              if (!m || typeof m !== 'object') continue;
              const prevM = members[id];
              const prevTime = Date.parse(prevM?.updatedAt || '') || 0;
              const nextTime = Date.parse(m.updatedAt || '') || 0;
              if (!prevM || nextTime >= prevTime) members[id] = m;
            }
          }
          if (typeof data?.updatedAt === 'string') {
            const t = Date.parse(data.updatedAt) || 0;
            if (t >= latestTime) {
              latestTime = t;
              latestUpdatedAt = data.updatedAt;
            }
          }
        } catch {}
      }
    } catch {}

    return { items, members, updatedAt: latestUpdatedAt };
  };

  const clampCount = (value: unknown): number => {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.min(1000000, Math.round(num));
  };

  const leaderboardOf = (members: Record<string, SyncMember>): SyncMember[] =>
    Object.values(members).sort((a, b) => {
      if (b.hours !== a.hours) return b.hours - a.hours;
      return b.episodes + b.chapters - (a.episodes + a.chapters);
    });

  app.get('/api/sync/:code', (req: Request, res: Response) => {
    const code = String(req.params.code || '').toLowerCase();
    if (!SYNC_CODE_PATTERN.test(code)) {
      return res.status(400).json({ error: 'Use 4-32 letters or numbers' });
    }
    const data = readSync(code);
    return res.json({ code, items: data.items, updatedAt: data.updatedAt });
  });

  app.get('/api/sync/:code/leaderboard', (req: Request, res: Response) => {
    const code = String(req.params.code || '').toLowerCase();
    if (!SYNC_CODE_PATTERN.test(code)) {
      return res.status(400).json({ error: 'Use 4-32 letters or numbers' });
    }
    const data = readSync(code);
    return res.json({ code, entries: leaderboardOf(data.members) });
  });

  app.post('/api/sync/:code', (req: Request, res: Response) => {
    const code = String(req.params.code || '').toLowerCase();
    if (!SYNC_CODE_PATTERN.test(code)) {
      return res.status(400).json({ error: 'Use 4-32 letters or numbers' });
    }
    const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
    const previous = readSync(code);
    const merged = mergeSyncItems(previous.items, incoming);
    const updatedAt = new Date().toISOString();
    const members = { ...previous.members };

    const rawMember = req.body?.member;
    let safeMemberId = 'shared';
    let memberRecord: Record<string, SyncMember> = {};
    if (rawMember && typeof rawMember.id === 'string' && rawMember.id.trim()) {
      const id = rawMember.id.trim().slice(0, 40);
      const name = String(rawMember.name || 'Guest').trim().slice(0, 24) || 'Guest';
      safeMemberId = id.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'shared';
      const entry: SyncMember = {
        id,
        name,
        hours: clampCount(rawMember.hours),
        episodes: clampCount(rawMember.episodes),
        chapters: clampCount(rawMember.chapters),
        completed: clampCount(rawMember.completed),
        updatedAt,
      };
      members[id] = entry;
      memberRecord = { [id]: entry };
    }

    try {
      // Write a per-member shard atomically so multiple local OS users on the
      // same laptop never collide on file ownership under ProgramData.
      atomicWriteJson(path.join(syncDir, `${code}--${safeMemberId}.json`), {
        items: merged,
        members: memberRecord,
        updatedAt,
      });
    } catch (err) {
      console.error('[API /sync] Error:', err);
      return res.status(500).json({ error: 'Could not save the sync' });
    }
    return res.json({ code, items: merged, entries: leaderboardOf(members), updatedAt });
  });

  // 4c-ii. Persistent local user backup across app/browser windows & laptop reboots
  const safeOsUser = (() => {
    try {
      return os.userInfo().username.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'local';
    } catch {
      return 'local';
    }
  })();
  const localStateFile = path.join(dataDir, `local-state--${safeOsUser}.json`);

  app.get('/api/local-state', (_req: Request, res: Response) => {
    try {
      if (!fs.existsSync(localStateFile)) {
        return res.json({ exists: false });
      }
      const raw = fs.readFileSync(localStateFile, 'utf8');
      const parsed = JSON.parse(raw);
      return res.json({ exists: true, ...parsed });
    } catch {
      return res.json({ exists: false });
    }
  });

  app.post('/api/local-state', (req: Request, res: Response) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const payload = {
        watchlist: Array.isArray(body.watchlist) ? body.watchlist.slice(0, 500) : [],
        theme: body.theme === 'dark' ? 'dark' : 'light',
        syncCode: typeof body.syncCode === 'string' ? body.syncCode : '',
        memberName: typeof body.memberName === 'string' ? body.memberName.slice(0, 24) : 'Guest',
        updatedAt: new Date().toISOString(),
      };
      atomicWriteJson(localStateFile, payload);
      return res.json({ ok: true, updatedAt: payload.updatedAt });
    } catch (err) {
      console.error('[API /local-state] Error:', err);
      return res.status(500).json({ error: 'Could not save local state' });
    }
  });

  // 4c-iii. Health & LAN discovery endpoints for single-instance app & local Wi-Fi sync
  const getLanUrls = (port: number): string[] => {
    const urls: string[] = [];
    try {
      const nets = os.networkInterfaces();
      for (const iface of Object.values(nets)) {
        if (!iface) continue;
        for (const addr of iface) {
          if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
            urls.push(`http://${addr.address}:${port}`);
          }
        }
      }
    } catch {}
    return [...new Set(urls)];
  };

  app.get('/api/health', (_req: Request, res: Response) => {
    return res.json({
      ok: true,
      app: 'eclipse-stream',
      port: PORT,
      dataDir,
      uptime: Math.round(process.uptime()),
    });
  });

  app.get('/api/network-info', (_req: Request, res: Response) => {
    return res.json({
      port: PORT,
      localUrl: `http://127.0.0.1:${PORT}`,
      lanUrls: getLanUrls(PORT),
      dataDir,
    });
  });

  // 4c-iv. On-air (OTA) update check & user-triggered self-update + restart
  let httpServer: ReturnType<typeof app.listen> | null = null;
  const hasGitRepo = fs.existsSync(path.join(__dirname, '.git'));
  const GITHUB_COMMIT_URL =
    'https://api.github.com/repos/prashanth-karanam/eclipse-stream/commits/main';

  interface OtaUpdateState {
    supported: boolean;
    state: 'idle' | 'checking' | 'updating' | 'restarting' | 'error';
    step: string;
    currentSha: string;
    currentMessage: string;
    latestSha: string;
    latestMessage: string;
    latestDate: string;
    updateAvailable: boolean;
    checkedAt: string | null;
    error: string | null;
  }

  const updateState: OtaUpdateState = {
    supported: hasGitRepo,
    state: 'idle',
    step: '',
    currentSha: '',
    currentMessage: '',
    latestSha: '',
    latestMessage: '',
    latestDate: '',
    updateAvailable: false,
    checkedAt: null,
    error: null,
  };

  let lastUpdateCheckMs = 0;
  let updateCheckPromise: Promise<OtaUpdateState> | null = null;

  const withPortableToolEnv = (): NodeJS.ProcessEnv => {
    const toolsRoot = path.join(os.homedir(), '.eclipse-stream-tools');
    const extras =
      process.platform === 'win32'
        ? [path.join(toolsRoot, 'git', 'cmd'), path.join(toolsRoot, 'node')]
        : [path.join(toolsRoot, 'node', 'bin')];
    const existing = extras.filter((d) => fs.existsSync(d));
    if (existing.length === 0) return process.env;
    const sep = path.delimiter;
    const cur = process.env.PATH || '';
    const missing = existing.filter((d) => !cur.split(sep).includes(d));
    if (missing.length === 0) return process.env;
    return { ...process.env, PATH: `${missing.join(sep)}${sep}${cur}` };
  };

  const runCmd = (
    cmd: string,
    args: string[],
    timeoutMs = 120000
  ): Promise<{ code: number; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const done = (code: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
      };

      const isWinNpm = process.platform === 'win32' && cmd === 'npm';
      const proc = spawn(isWinNpm ? 'cmd.exe' : cmd, isWinNpm ? ['/c', 'npm', ...args] : args, {
        cwd: __dirname,
        windowsHide: true,
        env: withPortableToolEnv(),
      });

      const timer = setTimeout(() => {
        try {
          proc.kill('SIGTERM');
        } catch {}
        done(1);
      }, timeoutMs);

      proc.stdout?.on('data', (d) => {
        stdout += String(d);
      });
      proc.stderr?.on('data', (d) => {
        stderr += String(d);
      });
      proc.on('error', (err) => {
        stderr += String(err);
        done(1);
      });
      proc.on('close', (code) => done(typeof code === 'number' ? code : 1));
    });

  const sha256File = (filePath: string): string => {
    try {
      return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    } catch {
      return '';
    }
  };

  const refreshLocalGitInfo = async () => {
    if (!hasGitRepo) return;
    const sha = await runCmd('git', ['rev-parse', 'HEAD'], 5000);
    if (sha.code === 0 && sha.stdout) updateState.currentSha = sha.stdout;
    const msg = await runCmd('git', ['log', '-1', '--pretty=%s'], 5000);
    if (msg.code === 0 && msg.stdout) updateState.currentMessage = msg.stdout;
  };

  const checkRemoteUpdate = async (forceFresh = false): Promise<OtaUpdateState> => {
    if (!hasGitRepo) return updateState;
    if (updateState.state === 'updating' || updateState.state === 'restarting') {
      return updateState;
    }
    const now = Date.now();
    if (!forceFresh && lastUpdateCheckMs > 0 && now - lastUpdateCheckMs < 60000) {
      return updateState;
    }
    if (updateCheckPromise) return updateCheckPromise;

    updateCheckPromise = (async () => {
      await refreshLocalGitInfo();
      const prevState = updateState.state === 'error' ? 'idle' : updateState.state;
      updateState.state = 'checking';
      updateState.error = null;

      try {
        const remote = await fetchJsonRaw(
          GITHUB_COMMIT_URL,
          { headers: { Accept: 'application/vnd.github+json' } },
          6000
        );
        if (remote && typeof remote.sha === 'string' && remote.sha) {
          updateState.latestSha = remote.sha.trim();
          updateState.latestMessage = String(remote.commit?.message || '')
            .split('\n')[0]
            .trim();
          updateState.latestDate = String(remote.commit?.committer?.date || '');
        } else {
          const ls = await runCmd('git', ['ls-remote', 'origin', 'refs/heads/main'], 8000);
          if (ls.code === 0 && ls.stdout) {
            const sha = ls.stdout.split(/\s+/)[0]?.trim() || '';
            if (sha) updateState.latestSha = sha;
          }
        }
        updateState.checkedAt = new Date().toISOString();
        lastUpdateCheckMs = Date.now();
        updateState.updateAvailable = Boolean(
          updateState.currentSha &&
            updateState.latestSha &&
            updateState.currentSha !== updateState.latestSha
        );
        updateState.state = prevState;
      } catch {
        updateState.state = prevState;
      } finally {
        updateCheckPromise = null;
      }
      return updateState;
    })();

    return updateCheckPromise;
  };

  const spawnReplacementServer = () => {
    const runtimeDir = path.join(os.homedir(), '.eclipse-stream-data');
    try {
      fs.mkdirSync(runtimeDir, { recursive: true });
    } catch {}
    const outLog = path.join(runtimeDir, 'server.out.log');
    const errLog = path.join(runtimeDir, 'server.err.log');
    const pidFile = path.join(runtimeDir, 'server.pid');

    let stdio: any = 'ignore';
    try {
      const outFd = fs.openSync(outLog, 'a');
      const errFd = fs.openSync(errLog, 'a');
      stdio = ['ignore', outFd, errFd];
    } catch {}

    const tsxCli = path.join(__dirname, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const serverEntry = path.join(__dirname, 'server.ts');
    const child = spawn(process.execPath, [tsxCli, serverEntry], {
      cwd: __dirname,
      detached: true,
      windowsHide: true,
      stdio,
      env: {
        ...withPortableToolEnv(),
        NODE_ENV: 'production',
        PORT: String(PORT),
        HOST: process.env.HOST || '0.0.0.0',
      },
    });

    if (child.pid) {
      try {
        fs.writeFileSync(pidFile, String(child.pid), 'utf8');
      } catch {}
    }
    child.unref();
  };

  const runOtaUpdate = async () => {
    await refreshLocalGitInfo();
    const prevSha = updateState.currentSha;
    const prevPkgHash = sha256File(path.join(__dirname, 'package.json'));

    try {
      updateState.state = 'updating';
      updateState.error = null;
      updateState.step = 'Downloading latest version...';

      const fetchRes = await runCmd('git', ['fetch', '--depth', '1', 'origin', 'main'], 60000);
      if (fetchRes.code !== 0) {
        throw new Error(fetchRes.stderr || 'Could not reach GitHub to fetch updates.');
      }

      const resetRes = await runCmd('git', ['reset', '--hard', 'origin/main'], 20000);
      if (resetRes.code !== 0) {
        throw new Error(resetRes.stderr || 'Could not apply git update.');
      }

      const nextPkgHash = sha256File(path.join(__dirname, 'package.json'));
      const tsxPath = path.join(__dirname, 'node_modules', 'tsx', 'dist', 'cli.mjs');
      const vitePath = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');

      if (prevPkgHash !== nextPkgHash || !fs.existsSync(tsxPath) || !fs.existsSync(vitePath)) {
        updateState.step = 'Installing updated dependencies...';
        const npmRes = await runCmd(
          'npm',
          ['install', '--no-audit', '--no-fund', '--no-package-lock'],
          180000
        );
        if (npmRes.code !== 0 || !fs.existsSync(tsxPath)) {
          throw new Error(npmRes.stderr || 'Dependency installation failed.');
        }
        try {
          fs.writeFileSync(
            path.join(__dirname, 'node_modules', '.eclipse-install-hash'),
            nextPkgHash,
            'utf8'
          );
        } catch {}
      }

      updateState.step = 'Building updated app...';
      const buildRes = await runCmd(process.execPath, [vitePath, 'build'], 120000);
      if (buildRes.code !== 0) {
        throw new Error(buildRes.stderr || 'App bundle build failed.');
      }

      await refreshLocalGitInfo();
      if (updateState.currentSha) {
        try {
          fs.writeFileSync(
            path.join(__dirname, 'dist', '.eclipse-build-sha'),
            updateState.currentSha,
            'utf8'
          );
        } catch {}
      }

      updateState.latestSha = updateState.currentSha;
      updateState.updateAvailable = false;
      updateState.state = 'restarting';
      updateState.step = 'Restarting Eclipse Stream...';

      setTimeout(() => {
        let handedOff = false;
        const finishRestart = () => {
          if (handedOff) return;
          handedOff = true;
          try {
            spawnReplacementServer();
          } catch (err) {
            console.error('[OTA] Restart spawn failed:', err);
          }
          process.exit(0);
        };
        try {
          (httpServer as any)?.closeAllConnections?.();
          if (httpServer) {
            httpServer.close(finishRestart);
            setTimeout(finishRestart, 1500).unref();
          } else {
            finishRestart();
          }
        } catch {
          finishRestart();
        }
      }, 500);
    } catch (err: any) {
      if (prevSha) {
        await runCmd('git', ['reset', '--hard', prevSha], 15000);
        await refreshLocalGitInfo();
      }
      updateState.state = 'error';
      updateState.step = '';
      updateState.error = err?.message ? String(err.message) : 'Update failed.';
    }
  };

  app.get('/api/update/status', async (req: Request, res: Response) => {
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';
    const data = await checkRemoteUpdate(fresh);
    return res.json(data);
  });

  app.post('/api/update/apply', (_req: Request, res: Response) => {
    if (!hasGitRepo) {
      return res.status(400).json({ error: 'OTA updates require a git-managed install.' });
    }
    if (updateState.state === 'updating' || updateState.state === 'restarting') {
      return res.status(202).json({ started: true, ...updateState });
    }
    void runOtaUpdate();
    return res.status(202).json({ started: true, ...updateState });
  });

  // 4d. Video download: find a stream, then remux it to one .mp4 file
  const DL_UA = PROBE_UA;
  const DL_EMBEDS = [
    {
      id: 'filmu',
      referer: 'https://embed.filmu.in/',
      build: (id: string, type: string, season: number, episode: number) =>
        type === 'movie'
          ? `https://embed.filmu.in/movie/${id}`
          : `https://embed.filmu.in/tv/${id}/${season}/${episode}`,
    },
    {
      id: 'catflix',
      referer: 'https://catflix.mov/',
      build: (id: string, type: string, season: number, episode: number) =>
        type === 'movie'
          ? `https://catflix.mov/media/tmdb-movie-${id}`
          : `https://catflix.mov/media/tmdb-tv-${id}/${season}/${episode}`,
    },
    {
      id: 'mapple',
      referer: 'https://mapple.rip/',
      build: (id: string, type: string, season: number, episode: number) =>
        type === 'movie'
          ? `https://mapple.rip/watch/movie/${id}`
          : `https://mapple.rip/watch/tv/${id}/${season}/${episode}`,
    },
  ];

  interface DownloadStream {
    kind: 'hls' | 'mp4';
    url: string;
    referer: string;
    host: string;
  }

  const findVideoStream = async (
    id: string,
    type: string,
    season: number,
    episode: number
  ): Promise<DownloadStream | null> => {
    const cacheKey = `dl-stream-${id}-${type}-${season}-${episode}`;
    const hit = getCached<DownloadStream | null>(cacheKey);
    if (hit !== null) return hit;

    for (const embed of DL_EMBEDS) {
      try {
        const res = await fetch(embed.build(id, type, season, episode), {
          headers: { 'User-Agent': DL_UA, Referer: embed.referer },
        });
        if (!res.ok) continue;
        const html = await res.text();
        const mp4 = html.match(/https?:\/\/[^"'\\\s]+\.mp4[^"'\\\s]*/i);
        const hls = html.match(/https?:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/i);
        if (mp4) {
          const found: DownloadStream = { kind: 'mp4', url: mp4[0], referer: embed.referer, host: embed.id };
          setCached(cacheKey, found, 5 * 60 * 1000);
          return found;
        }
        if (hls) {
          const found: DownloadStream = { kind: 'hls', url: hls[0], referer: embed.referer, host: embed.id };
          setCached(cacheKey, found, 5 * 60 * 1000);
          return found;
        }
      } catch (err) {
        console.error(`[download] ${embed.id} failed:`, err);
      }
    }
    console.error(`[download] no stream found for ${id} ${type} ${season}x${episode}`);
    setCached(cacheKey, null, 2 * 60 * 1000);
    return null;
  };

  // Playlist and segment proxy: the hosts name their video parts .png, so
  // ffmpeg needs clean URLs (that end in .ts) to read them as video.
  const selfBase = () => `http://127.0.0.1:${PORT}`;
  const encodeTarget = (url: string, referer: string) =>
    Buffer.from(JSON.stringify({ u: url, r: referer }), 'utf8').toString('base64url');
  const decodeTarget = (token: string): { u: string; r: string } | null => {
    try {
      const data = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
      if (typeof data?.u === 'string') return { u: data.u, r: String(data.r || '') };
      return null;
    } catch {
      return null;
    }
  };

  app.get('/api/dl/playlist/:token/list.m3u8', async (req: Request, res: Response) => {
    const decoded = decodeTarget(String(req.params.token || ''));
    if (!decoded) return res.status(400).send('Bad url');
    const target = decoded.u;
    const referer = decoded.r;
    if (!/^https?:\/\//.test(target)) return res.status(400).send('Bad url');
    try {
      const upstream = await fetch(target, {
        headers: { 'User-Agent': DL_UA, ...(referer ? { Referer: referer } : {}) },
      });
      if (!upstream.ok) return res.status(upstream.status).send('Upstream said no');
      const text = await upstream.text();
      const makeLink = (raw: string, playlist: boolean) => {
        const abs = new URL(raw, target).toString();
        const token = encodeTarget(abs, referer);
        return playlist
          ? `${selfBase()}/api/dl/playlist/${token}/list.m3u8`
          : `${selfBase()}/api/dl/seg/${token}/part.ts`;
      };
      const lines = text
        .split(/\r?\n/)
        // Subtitle tracks are not part of the saved video and some are .vtt.
        .filter((line) => !/^#EXT-X-MEDIA:.*TYPE=SUBTITLES/i.test(line.trim()))
        .map((line) => {
          const trimmed = line.trim().replace(/SUBTITLES="[^"]*",?/i, '');
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return trimmed.replace(/URI="([^"]+)"/g, (_m, uri: string) =>
              `URI="${makeLink(uri, /\.m3u8(\?|$)/.test(uri))}"`
            );
          }
          return makeLink(trimmed, /\.m3u8(\?|$)/.test(trimmed));
        });
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      return res.send(lines.join('\n'));
    } catch {
      return res.status(502).send('Could not read the playlist');
    }
  });

  app.get('/api/dl/seg/:token/part.ts', async (req: Request, res: Response) => {
    const decoded = decodeTarget(String(req.params.token || ''));
    if (!decoded || !/^https?:\/\//.test(decoded.u)) return res.status(400).end();
    try {
      const upstream = await fetch(decoded.u, {
        headers: { 'User-Agent': DL_UA, ...(decoded.r ? { Referer: decoded.r } : {}) },
      });
      if (!upstream.ok || !upstream.body) return res.status(502).end();
      res.setHeader('Content-Type', 'video/mp2t');
      const length = upstream.headers.get('content-length');
      if (length) res.setHeader('Content-Length', length);
      Readable.fromWeb(upstream.body as any).pipe(res);
    } catch {
      res.status(502).end();
    }
  });

  let ffmpegReady: boolean | null = null;
  const hasFfmpeg = async (): Promise<boolean> => {
    if (ffmpegReady !== null) return ffmpegReady;
    ffmpegReady = await new Promise<boolean>((resolve) => {
      try {
        const probe = spawn('ffmpeg', ['-version']);
        probe.on('error', () => resolve(false));
        probe.on('exit', (code) => resolve(code === 0));
      } catch {
        resolve(false);
      }
    });
    return ffmpegReady;
  };

  app.get('/api/download/check', async (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const type = req.query.type === 'tv' ? 'tv' : 'movie';
    if (!id) return res.status(400).json({ error: 'Missing id' });
    const stream = await findVideoStream(id, type, Number(req.query.season) || 1, Number(req.query.episode) || 1);
    const ffmpeg = await hasFfmpeg();
    return res.json({
      available: Boolean(stream) && (stream?.kind === 'mp4' || ffmpeg),
      kind: stream?.kind || null,
      host: stream?.host || null,
      ffmpeg,
    });
  });

  app.get('/api/download/video', async (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const type = req.query.type === 'tv' ? 'tv' : 'movie';
    const season = Number(req.query.season) || 1;
    const episode = Number(req.query.episode) || 1;
    if (!id) return res.status(400).json({ error: 'Missing id' });

    const stream = await findVideoStream(id, type, season, episode);
    if (!stream) return res.status(404).json({ error: 'No download source found for this title.' });

    const safeTitle =
      String(req.query.title || 'video')
        .replace(/[^\w .-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60) || 'video';
    const fileName = `${safeTitle}${type === 'tv' ? ` S${season}E${episode}` : ''}.mp4`;

    if (stream.kind === 'mp4') {
      try {
        const upstream = await fetch(stream.url, {
          headers: { 'User-Agent': DL_UA, Referer: stream.referer },
        });
        if (!upstream.ok || !upstream.body) {
          return res.status(502).json({ error: 'The file host refused the download.' });
        }
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        const length = upstream.headers.get('content-length');
        if (length) res.setHeader('Content-Length', length);
        return Readable.fromWeb(upstream.body as any).pipe(res);
      } catch {
        return res.status(502).json({ error: 'The file host refused the download.' });
      }
    }

    if (!(await hasFfmpeg())) {
      return res.status(501).json({ error: 'ffmpeg is needed to save this stream. Install it, then try again.' });
    }

    const playlistUrl = `${selfBase()}/api/dl/playlist/${encodeTarget(
      stream.url,
      stream.referer
    )}/list.m3u8`;

    // ffmpeg writes the file on disk first (a pipe is not reliable on Windows),
    // then the file goes to the browser as one attachment.
    const dlDir = path.join(process.env.TEMP || '/tmp', 'eclipse-stream-dl');
    try {
      fs.mkdirSync(dlDir, { recursive: true });
    } catch {}
    const outPath = path.join(dlDir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`);

    const args = ['-y', '-loglevel', 'error'];
    if (req.query.seconds) args.push('-t', String(Number(req.query.seconds) || 60));
    args.push(
      '-allowed_extensions',
      'ALL',
      '-i',
      playlistUrl,
      '-map',
      '0:v:0?',
      '-map',
      '0:a:0?',
      '-c',
      'copy',
      '-movflags',
      'faststart',
      '-f',
      'mp4',
      outPath
    );

    const proc = spawn('ffmpeg', args);
    let cancelled = false;
    proc.stderr?.on('data', (chunk) => {
      console.error('[download] ffmpeg:', String(chunk).slice(0, 200));
    });
    req.on('aborted', () => {
      cancelled = true;
      if (!proc.killed) proc.kill();
    });
    proc.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'Could not start ffmpeg.' });
    });
    proc.on('close', (code) => {
      const cleanup = () => {
        fs.unlink(outPath, () => {});
      };
      if (cancelled) return cleanup();
      let size = 0;
      try {
        size = fs.statSync(outPath).size;
      } catch {}
      if (code !== 0 || size === 0) {
        cleanup();
        if (!res.headersSent) {
          res.status(502).json({ error: 'The stream could not be saved. Try another title.' });
        }
        return;
      }
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(size));
      const readStream = fs.createReadStream(outPath);
      readStream.pipe(res);
      readStream.on('close', cleanup);
      readStream.on('error', () => {
        cleanup();
        res.end();
      });
    });
  });

  // 5. Resolve TMDB ID on demand for Anime / Titles
  app.get('/api/resolve-tmdb', async (req: Request, res: Response) => {
    const title = String(req.query.title || '').trim();
    const type = req.query.type === 'movie' ? 'movie' : 'tv';
    const year = String(req.query.year || '');
    if (!title) return res.status(400).json({ error: 'Missing title' });

    const resolved = await resolveAnimeTmdbMapping(
      title,
      type,
      Number(year) || undefined,
      null,
      Number(req.query.episodes) || undefined
    );
    if (!resolved) return res.json({ tmdbId: null });
    return res.json({
      tmdbId: resolved.tmdbId,
      matchedTitle: resolved.matchedTitle,
      tmdbSeason: resolved.season,
      episodeBase: resolved.episodeBase,
      episodeCount: resolved.episodeCount,
    });
  });

  // 6. MangaPill source (second manga source, Mihon-style)
  app.get('/api/manga/pill/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'Missing query' });
    const series = await searchPill(q);
    if (!series) return res.json({ series: null, chapters: [] });
    const chapters = await pillChapters(series.id, series.slug);
    return res.json({ series, chapters });
  });

  // 6b. Atsumaru source (general manga + manhwa source, JSON API)
  app.get('/api/manga/atsu/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'Missing query' });
    const hit = await atsuSearch(q);
    if (!hit) return res.json({ series: null, chapters: [] });
    const chapters = await atsuChapters(hit.id);
    return res.json({ series: hit, chapters });
  });

  // 7. Live source health: which players answer for this exact title/episode
  app.get('/api/sources/health', async (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const type = req.query.type === 'movie' ? 'movie' : 'tv';
    const season = Number(req.query.season) || 1;
    const episode = Number(req.query.episode) || 1;
    const anilistId = String(req.query.anilist || '');
    const malId = String(req.query.mal || '');
    const tmdbSeason = Number(req.query.tseason) || season;
    const episodeBase = Math.max(0, Number(req.query.epbase) || 0);
    if (!id && !malId) return res.status(400).json({ status: {} });

    const cacheKey = `health-${type}-${id}-${season}-${episode}-${anilistId}-${malId}-${tmdbSeason}-${episodeBase}`;
    const hit = getCached<Record<string, boolean>>(cacheKey);
    if (hit) return res.json({ status: hit });

    const servers = IN_SITE_EMBED_SERVERS.filter((server) => server.category !== 'trailer');
    // Every check runs at the same time, and a second caller waits on the same
    // checks instead of starting a new round.
    const status = await once<Record<string, boolean>>(cacheKey, async () => {
      const result: Record<string, boolean> = {};
      await Promise.all(
        servers.map(async (server) => {
          // Anime players take the MAL id and the arc episode. The TMDB players
          // take the series id and the episode inside the TMDB season.
          const target = server.needsAnimeId
            ? { season, episode }
            : { season: tmdbSeason, episode: episode + episodeBase };
          const url = server.buildUrl({
            tmdbId: id || undefined,
            malId: malId || undefined,
            season: target.season,
            episode: target.episode,
            type,
            anilistId: anilistId || undefined,
          });
          if (!url) {
            result[server.id] = false;
            return;
          }
          result[server.id] = await isSourceFrameable(url);
        })
      );
      setCached(cacheKey, result, 10 * 60 * 1000);
      return result;
    });

    return res.json({ status });
  });

  // 8. Safe Image Proxy (Bypasses MangaDex Referer hotlink blocking)
  const ALLOWED_IMG_HOSTS = [
    'uploads.mangadex.org',
    'image.tmdb.org',
    's4.anilist.co',
    'cdn.myanimelist.net',
    'static.tvmaze.com',
    'cdn.readdetectiveconan.com',
    'cdn.atsu.moe',
  ];

  app.get('/api/img', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '');
    if (!rawUrl) return res.status(400).end();

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).end();
    }

    const isAllowed =
      parsed.protocol === 'https:' &&
      (ALLOWED_IMG_HOSTS.includes(parsed.hostname) || parsed.hostname.endsWith('.mangadex.network'));

    if (!isAllowed) {
      return res.status(403).end();
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const isPill = parsed.hostname.endsWith('readdetectiveconan.com');
      const isAtsu = parsed.hostname.endsWith('atsu.moe');
      const imgRes = await fetch(rawUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': isPill || isAtsu ? PROBE_UA : 'EclipseStream/2.0',
          'Referer': isPill ? 'https://mangapill.com/' : isAtsu ? 'https://atsu.moe/' : 'https://mangadex.org/',
        },
      });
      clearTimeout(timer);

      if (!imgRes.ok) return res.status(imgRes.status).end();

      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      const length = imgRes.headers.get('content-length');
      if (length) res.setHeader('Content-Length', length);

      // Pass the bytes on as they come: the first page appears sooner.
      if (imgRes.body) {
        Readable.fromWeb(imgRes.body as any).pipe(res);
        return;
      }
      const buffer = Buffer.from(await imgRes.arrayBuffer());
      return res.send(buffer);
    } catch {
      return res.status(502).end();
    }
  });

  // Vite middleware in development, static dist in production
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.join(__dirname, 'dist'));
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const HOST = process.env.HOST || '0.0.0.0';
  httpServer = app.listen(PORT, HOST, () => {
    console.log(`[Eclipse Stream] Server running at http://127.0.0.1:${PORT}`);
    const lanUrls = getLanUrls(PORT);
    for (const url of lanUrls) {
      console.log(`[Eclipse Stream] Local network URL: ${url}`);
    }
    console.log(`[Eclipse Stream] Persistent data: ${dataDir}`);
  });

  const shutdown = () => {
    httpServer?.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGBREAK', shutdown);
}

startServer();
