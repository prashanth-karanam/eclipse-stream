import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { MediaItem, ManhwaChapter } from '../types/media';
import {
  buildEmbedUrl,
  fetchManhwaPages,
  fetchMediaDetails,
  fetchSourceHealth,
  getAvailableServersForMedia,
  resolveTmdbId,
} from '../services/api';
import {
  X,
  ArrowLeft,
  RotateCcw,
  RefreshCw,
  Maximize,
  Minimize,
  Maximize2,
  Minimize2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  AlignJustify,
  Square,
  ExternalLink,
  ImageOff,
  Download,
} from 'lucide-react';
import { CheckToggle } from './CheckToggle';

interface PlayerModalProps {
  media: MediaItem | null;
  initialSeason?: number;
  initialEpisode?: number;
  initialChapterId?: string;
  onClose: () => void;
  onUpdateProgress?: (mediaId: string, progress: number, season?: number) => void;
}

/**
 * True when this page itself runs inside a sandboxed frame (a preview panel,
 * for example). Every frame inside it is sandboxed too, and the video hosts
 * then answer "this player can't run inside a sandboxed frame".
 */
function isSandboxedFrame(): boolean {
  try {
    const probe = document.createElement('iframe');
    probe.style.display = 'none';
    document.body.appendChild(probe);
    const origin = probe.contentWindow?.origin;
    probe.remove();
    return origin === 'null';
  } catch {
    return true;
  }
}

const controlCls =
  'h-8 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors';

export const PlayerModal: React.FC<PlayerModalProps> = ({
  media,
  initialSeason = 1,
  initialEpisode = 1,
  initialChapterId,
  onClose,
  onUpdateProgress,
}) => {
  const [enrichedMedia, setEnrichedMedia] = useState<MediaItem | null>(media);
  const [loadingMedia, setLoadingMedia] = useState(false);

  // Empty means "use the best source for this title", so the frame loads the
  // right player on its very first try.
  const [chosenServer, setChosenServer] = useState<string>('');
  const [season, setSeason] = useState<number>(initialSeason);
  const [episode, setEpisode] = useState<number>(initialEpisode);
  const [iframeKey, setIframeKey] = useState<number>(0);
  const [sourceHealth, setSourceHealth] = useState<Record<string, boolean> | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [isTheater, setIsTheater] = useState<boolean>(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState<boolean>(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState<boolean>(false);
  const [showFsControls, setShowFsControls] = useState<boolean>(true);
  const fsHideTimerRef = useRef<number | null>(null);
  const [sandboxedPage, setSandboxedPage] = useState<boolean>(false);

  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;

  useEffect(() => {
    setSandboxedPage(isSandboxedFrame());
  }, []);
  const [loggedConfirm, setLoggedConfirm] = useState<boolean>(false);

  const [activeChapterId, setActiveChapterId] = useState<string>(initialChapterId || '');
  const [pages, setPages] = useState<string[]>([]);
  const [loadingPages, setLoadingPages] = useState<boolean>(false);
  const [readerWidth, setReaderWidth] = useState<'compact' | 'standard' | 'wide'>('standard');
  const [readerMode, setReaderMode] = useState<'strip' | 'single'>('strip');
  const [downloadNote, setDownloadNote] = useState<string>('');
  const [currentPageIdx, setCurrentPageIdx] = useState<number>(0);

  const getFullscreenEl = (): Element | null =>
    document.fullscreenElement ||
    (document as unknown as { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ||
    null;

  const toggleFullscreen = useCallback(async () => {
    if (getFullscreenEl()) {
      try {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if ((document as unknown as { webkitExitFullscreen?: () => Promise<void> }).webkitExitFullscreen) {
          await (document as unknown as { webkitExitFullscreen: () => Promise<void> }).webkitExitFullscreen();
        }
      } catch {}
      setIsNativeFullscreen(false);
      setIsPseudoFullscreen(false);
      return;
    }

    if (isPseudoFullscreen) {
      setIsPseudoFullscreen(false);
      return;
    }

    const el = modalRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> })
      | null;
    if (!el) return;

    try {
      if (el.requestFullscreen) {
        await el.requestFullscreen();
        setIsNativeFullscreen(true);
        return;
      }
      if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
        setIsNativeFullscreen(true);
        return;
      }
    } catch {
      // Browser or parent frame blocked native fullscreen; fall back to full-viewport mode.
    }
    setIsPseudoFullscreen(true);
  }, [isPseudoFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(getFullscreenEl());
      setIsNativeFullscreen(active);
      if (active) setIsPseudoFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  const revealFsControls = useCallback(() => {
    setShowFsControls(true);
    if (fsHideTimerRef.current) window.clearTimeout(fsHideTimerRef.current);
    fsHideTimerRef.current = window.setTimeout(() => {
      setShowFsControls(false);
    }, 2500);
  }, []);

  useEffect(() => {
    if (!isFullscreen) {
      setShowFsControls(true);
      if (fsHideTimerRef.current) window.clearTimeout(fsHideTimerRef.current);
      return;
    }
    revealFsControls();
    return () => {
      if (fsHideTimerRef.current) window.clearTimeout(fsHideTimerRef.current);
    };
  }, [isFullscreen, revealFsControls]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const token = `player-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      window.history.pushState({ eclipsePlayerToken: token }, '');
    } catch {}

    const onPopState = () => {
      onCloseRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      if (getFullscreenEl() && document.exitFullscreen) {
        try {
          void document.exitFullscreen();
        } catch {}
      }
      try {
        if (window.history.state?.eclipsePlayerToken === token) {
          window.history.back();
        }
      } catch {}
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);

      if (e.key === 'Escape') {
        if (getFullscreenEl()) return;
        if (isPseudoFullscreen) {
          setIsPseudoFullscreen(false);
          return;
        }
        onClose();
        return;
      }

      if ((e.altKey && e.key === 'ArrowLeft') || e.key === 'BrowserBack') {
        e.preventDefault();
        onClose();
        return;
      }

      if (!inInput && e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose, isPseudoFullscreen, toggleFullscreen]);

  const isReading = (item: MediaItem | null) =>
    item?.category === 'manhwa' || item?.category === 'manga' || item?.type === 'manga';

  // Load seasons, a TMDB id for anime, or the chapter list for comics.
  useEffect(() => {
    if (!media) return;
    let cancelled = false;
    setEnrichedMedia(media);
    setSeason(initialSeason);
    setEpisode(initialEpisode);

    const needsDetails =
      !media.seasons?.length ||
      (media.category === 'anime' && !media.tmdbId) ||
      (isReading(media) && !media.chapters?.length);

    if (needsDetails) {
      setLoadingMedia(true);
      fetchMediaDetails(media.source, media.sourceId)
        .then(async (full) => {
          if (cancelled) return;
          if (full.category === 'anime' && !full.tmdbId) {
            const resolved = await resolveTmdbId(
              full.title,
              full.type === 'movie' ? 'movie' : 'tv',
              full.year,
              typeof full.totalEpisodes === 'number' ? full.totalEpisodes : undefined
            );
            if (resolved && !cancelled) {
              full.tmdbId = resolved.tmdbId;
              full.tmdbSeason = resolved.tmdbSeason;
              full.episodeBase = resolved.episodeBase;
            }
          }
          if (cancelled) return;
          setEnrichedMedia(full);
          if (isReading(full) && full.chapters?.length) {
            const first = full.chapters.find((c) => c.id === initialChapterId) || full.chapters[0];
            if (first) setActiveChapterId(first.id);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingMedia(false);
        });
    } else if (isReading(media) && media.chapters?.length) {
      const target = media.chapters.find((c) => c.id === initialChapterId) || media.chapters[0];
      if (target) setActiveChapterId(target.id);
    }

    return () => {
      cancelled = true;
    };
  }, [media, initialChapterId, initialSeason, initialEpisode]);

  const currentMedia = enrichedMedia || media;
  const reading = isReading(currentMedia);
  const isEpisodic =
    !reading &&
    (currentMedia?.type === 'tv' ||
      currentMedia?.category === 'series' ||
      currentMedia?.category === 'anime' ||
      currentMedia?.category === 'kdrama');

  const availableServers = useMemo(() => {
    if (!currentMedia || reading) return [];
    return getAvailableServersForMedia(currentMedia);
  }, [currentMedia, reading]);

  const selectedServer = chosenServer || availableServers[0]?.id || 'vidlink';

  // Warm the DNS and the TLS handshake of the top players while the frame is
  // still being drawn, so the video starts sooner.
  useEffect(() => {
    if (!currentMedia || reading || availableServers.length === 0) return;
    const links: HTMLLinkElement[] = [];
    const seen = new Set<string>();
    for (const server of availableServers.slice(0, 3)) {
      const url = buildEmbedUrl(currentMedia, server.id, season, episode);
      if (!url) continue;
      let origin = '';
      try {
        origin = new URL(url).origin;
      } catch {
        continue;
      }
      if (seen.has(origin)) continue;
      seen.add(origin);
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      document.head.appendChild(link);
      links.push(link);
    }
    return () => links.forEach((link) => link.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentMedia?.id, reading, season, episode]);

  // Ask the server which sources answer right now, so dead hosts never show.
  useEffect(() => {
    if (!currentMedia || reading || (!currentMedia.tmdbId && !currentMedia.malId)) {
      setSourceHealth({});
      return;
    }
    let cancelled = false;
    setSourceHealth(null);
    fetchSourceHealth(currentMedia, season, episode).then((map) => {
      if (!cancelled) setSourceHealth(map);
    });
    return () => {
      cancelled = true;
    };
  }, [currentMedia, reading, season, episode]);

  const visibleServers = useMemo(() => {
    if (!sourceHealth) return availableServers;
    const healthy = availableServers.filter((s) => sourceHealth[s.id] !== false);
    return healthy.length > 0 ? healthy : availableServers;
  }, [availableServers, sourceHealth]);

  // Switch only when the live check says the current source is dead, so a
  // working frame is never reloaded for nothing.
  useEffect(() => {
    if (visibleServers.length === 0) return;
    if (!visibleServers.some((s) => s.id === selectedServer)) {
      setChosenServer(visibleServers[0].id);
    }
  }, [visibleServers, selectedServer]);

  const chapters = useMemo<ManhwaChapter[]>(() => {
    if (!currentMedia?.chapters) return [];
    return currentMedia.chapters.filter((c) => c.pages > 0 && !c.externalUrl);
  }, [currentMedia?.chapters]);

  const activeChapter = useMemo(
    () => chapters.find((c) => c.id === activeChapterId) || chapters[0] || null,
    [chapters, activeChapterId]
  );

  useEffect(() => {
    if (!reading || !activeChapter?.id) {
      setPages([]);
      return;
    }
    let cancelled = false;
    setLoadingPages(true);
    setCurrentPageIdx(0);

    fetchManhwaPages(activeChapter.id)
      .then((list) => {
        if (!cancelled) setPages(list);
      })
      .finally(() => {
        if (!cancelled) setLoadingPages(false);
      });

    return () => {
      cancelled = true;
    };
  }, [reading, activeChapter?.id]);

  if (!currentMedia) return null;

  const seasons = currentMedia.seasons?.length
    ? currentMedia.seasons
    : [{ seasonNumber: 1, name: 'Season 1', episodeCount: currentMedia.totalEpisodes || 12 }];

  const currentSeasonObj = seasons.find((s) => s.seasonNumber === season) || seasons[0];
  const episodeCount = Math.max(1, currentSeasonObj?.episodeCount || currentMedia.totalEpisodes || 12);

  const embedUrl = reading ? null : buildEmbedUrl(currentMedia, selectedServer, season, episode);

  // Auto-open the next chapter when the reader reaches the last page.
  const currentChapterIdx = chapters.findIndex((c) => c.id === activeChapter?.id);

  const selectChapter = (ch: ManhwaChapter) => {
    setActiveChapterId(ch.id);
    setLoggedConfirm(false);
    const chNum = Math.max(1, Math.round(parseFloat(ch.chapter) || 1));
    onUpdateProgress?.(currentMedia.id, chNum);
  };

  const changeEpisode = (next: number) => {
    if (next < 1 || next > episodeCount) return;
    setEpisode(next);
    setLoggedConfirm(false);
    setIframeKey((k) => k + 1);
    onUpdateProgress?.(currentMedia.id, next, season);
  };

  // Arrow keys move through episodes or chapters.
  useEffect(() => {
    const onArrow = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const step = e.key === 'ArrowRight' ? 1 : -1;
      if (reading && activeChapter) {
        const index = chapters.findIndex((c) => c.id === activeChapter.id);
        const next = chapters[index + step];
        if (next) selectChapter(next);
      } else if (!reading) {
        changeEpisode(episode + step);
      }
    };
    window.addEventListener('keydown', onArrow);
    return () => window.removeEventListener('keydown', onArrow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, chapters, activeChapter, episode, episodeCount, season]);

  // Save the movie or episode as one .mp4 file (the server remuxes the stream).
  const startVideoDownload = async () => {
    if (!currentMedia.tmdbId || reading) return;
    setDownloadNote('Checking for a downloadable file...');
    const params = new URLSearchParams({
      id: String(currentMedia.tmdbId),
      type: isEpisodic ? 'tv' : 'movie',
      season: String(season),
      episode: String(episode),
    });
    try {
      const res = await fetch(`/api/download/check?${params.toString()}`);
      const data = await res.json();
      if (!data.ffmpeg) {
        setDownloadNote('This computer needs ffmpeg to save videos.');
        setTimeout(() => setDownloadNote(''), 7000);
        return;
      }
      if (!data.available) {
        setDownloadNote('No downloadable file found for this title. Try another title.');
        setTimeout(() => setDownloadNote(''), 7000);
        return;
      }
      setDownloadNote('Download started. It saves when ready, without subtitles.');
      const frame = document.createElement('iframe');
      frame.style.display = 'none';
      frame.src = `/api/download/video?${params.toString()}&title=${encodeURIComponent(
        currentMedia.title
      )}`;
      document.body.appendChild(frame);
      setTimeout(() => frame.remove(), 120000);
      setTimeout(() => setDownloadNote(''), 8000);
    } catch {
      setDownloadNote('Could not start the download.');
      setTimeout(() => setDownloadNote(''), 6000);
    }
  };

  const markWatched = () => {
    // The checkbox stays on for this chapter or episode; the next one resets it.
    setLoggedConfirm(true);
    const progress = reading
      ? Math.max(1, Math.round(parseFloat(activeChapter?.chapter || '1') || 1))
      : episode;
    onUpdateProgress?.(currentMedia.id, progress, reading ? undefined : season);
  };

  const handleClose = useCallback(async () => {
    if (getFullscreenEl() && document.exitFullscreen) {
      try {
        await document.exitFullscreen();
      } catch {}
    }
    setIsPseudoFullscreen(false);
    onClose();
  }, [onClose]);

  const widthClass =
    readerWidth === 'compact' ? 'max-w-xl' : readerWidth === 'wide' ? 'max-w-5xl' : 'max-w-3xl';

  const isEdgeToEdge = isFullscreen || isTheater;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm ${
        isEdgeToEdge ? 'p-0' : 'p-2 sm:p-4'
      }`}
    >
      <div
        ref={modalRef}
        onMouseMove={isFullscreen && !reading ? revealFsControls : undefined}
        className={`relative flex flex-col bg-white dark:bg-zinc-950 overflow-hidden w-full min-h-0 transition-all duration-200 ${
          isEdgeToEdge
            ? 'max-w-none w-screen h-dvh rounded-none border-0 shadow-none'
            : 'max-w-6xl h-[90vh] border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl'
        }`}
      >
        {/* Title bar (auto-hidden in video fullscreen; hover pill takes over) */}
        {(!isFullscreen || reading) && (
          <div className="flex items-center justify-between gap-4 px-3 sm:px-5 h-14 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <button
                onClick={handleClose}
                title="Back to Eclipse Stream"
                aria-label="Back to Eclipse Stream"
                className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Back</span>
              </button>
              <h2 className="font-heading text-sm sm:text-base font-bold text-zinc-950 dark:text-white truncate">
                {currentMedia.title}
              </h2>
              {isEpisodic && (
                <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400 shrink-0">
                  S{season} · E{episode}
                </span>
              )}
              {reading && activeChapter && (
                <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400 shrink-0">
                  Ch. {activeChapter.chapter}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => setIsTheater((t) => !t)}
                title={isTheater ? 'Windowed size' : 'Expand to window'}
                aria-label={isTheater ? 'Exit theater mode' : 'Enter theater mode'}
                className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
              >
                {isTheater ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
              <button
                onClick={toggleFullscreen}
                title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
              >
                {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
              </button>
              <button
                onClick={handleClose}
                aria-label="Close player"
                className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Viewport */}
        <div className="relative flex-1 min-h-0 min-w-0 bg-zinc-950 overflow-hidden flex flex-col">
          {/* Floating fullscreen pill for video mode */}
          {isFullscreen && !reading && (
            <div
              className={`absolute top-3 right-3 z-20 flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-zinc-950/75 text-white border border-white/15 backdrop-blur-md transition-opacity duration-200 ${
                showFsControls ? 'opacity-95' : 'opacity-25 hover:opacity-100'
              }`}
            >
              {isEpisodic && (
                <>
                  <button
                    onClick={() => changeEpisode(episode - 1)}
                    disabled={episode <= 1}
                    aria-label="Previous episode"
                    className="p-1 rounded-full hover:bg-white/15 disabled:opacity-30 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-[11px] px-1">
                    S{season}·E{episode}
                  </span>
                  <button
                    onClick={() => changeEpisode(episode + 1)}
                    disabled={episode >= episodeCount}
                    aria-label="Next episode"
                    className="p-1 rounded-full hover:bg-white/15 disabled:opacity-30 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                onClick={toggleFullscreen}
                title="Exit fullscreen (F / Esc)"
                aria-label="Exit fullscreen"
                className="p-1 rounded-full hover:bg-white/15 cursor-pointer"
              >
                <Minimize className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={handleClose}
                title="Close player"
                aria-label="Close player"
                className="p-1 rounded-full hover:bg-white/15 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!reading &&
            (loadingMedia && !embedUrl ? (
              <div className="flex-1 flex flex-col items-center justify-center text-zinc-400 gap-3">
                <Loader2 className="w-6 h-6 animate-spin" />
                <span className="text-xs">Finding a source...</span>
              </div>
            ) : embedUrl ? (
              <iframe
                key={`${selectedServer}-${season}-${episode}-${iframeKey}`}
                src={embedUrl}
                className="w-full h-full flex-1 border-0 bg-black"
                referrerPolicy="no-referrer"
                // Wildcard fullscreen delegation lets nested CDN players inside
                // cross-origin embeds enter native fullscreen cleanly.
                allow="autoplay *; fullscreen *; picture-in-picture *; encrypted-media *; accelerometer *; gyroscope *"
                allowFullScreen
                {...({ webkitallowfullscreen: 'true', mozallowfullscreen: 'true' } as Record<
                  string,
                  string
                >)}
                title={`${currentMedia.title} stream`}
              />
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 p-8 text-center">
                <p className="text-sm font-medium text-white">No source for this title yet</p>
                <p className="text-xs text-zinc-400 max-w-sm">
                  Pick another title, or try again after the metadata syncs.
                </p>
              </div>
            ))}

          {reading && (
            <div className="flex-1 min-h-0 overflow-y-auto bg-zinc-100 dark:bg-zinc-950">
              {loadingMedia || loadingPages ? (
                <div className="h-full flex flex-col items-center justify-center text-zinc-500 dark:text-zinc-400 gap-3 py-20">
                  <Loader2 className="w-6 h-6 animate-spin" />
                  <span className="text-xs">Loading pages...</span>
                </div>
              ) : pages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center gap-3 p-8 text-center">
                  <ImageOff className="w-7 h-7 text-zinc-400" />
                  <p className="text-sm font-semibold text-zinc-900 dark:text-white">
                    Pages are not ready for this title
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm">
                    The source has no scanned pages for it yet. Try another title from the list.
                  </p>
                </div>
              ) : readerMode === 'strip' ? (
                <div className={`mx-auto ${widthClass} py-4 px-2 sm:px-4 space-y-1`}>
                  {pages.map((pageUrl, idx) => (
                    <img
                      key={pageUrl}
                      src={pageUrl}
                      alt={`Page ${idx + 1}`}
                      loading={idx < 3 ? 'eager' : 'lazy'}
                      decoding="async"
                      className="w-full h-auto block bg-zinc-200 dark:bg-zinc-900"
                    />
                  ))}

                  <div className="py-10 flex items-center justify-center gap-3">
                    <button
                      onClick={() => currentChapterIdx > 0 && selectChapter(chapters[currentChapterIdx - 1])}
                      disabled={currentChapterIdx <= 0}
                      className={`${controlCls} px-4 text-xs font-semibold disabled:opacity-40 cursor-pointer`}
                    >
                      Previous
                    </button>
                    <button
                      onClick={() =>
                        currentChapterIdx >= 0 &&
                        currentChapterIdx < chapters.length - 1 &&
                        selectChapter(chapters[currentChapterIdx + 1])
                      }
                      disabled={currentChapterIdx < 0 || currentChapterIdx >= chapters.length - 1}
                      className="h-8 px-4 rounded-lg bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      Next Chapter
                    </button>
                  </div>
                </div>
              ) : (
                <div className="h-full min-h-0 flex flex-col items-center justify-between p-2 sm:p-4">
                  <div className="flex-1 min-h-0 flex items-center justify-center w-full overflow-hidden">
                    <img
                      src={pages[currentPageIdx]}
                      alt={`Page ${currentPageIdx + 1}`}
                      onClick={() => setCurrentPageIdx((i) => Math.min(pages.length - 1, i + 1))}
                      className="max-h-full max-w-full w-auto h-auto object-contain cursor-pointer"
                    />
                  </div>
                  <div className="pt-3 flex items-center gap-3 shrink-0">
                    <button
                      onClick={() => setCurrentPageIdx((i) => Math.max(0, i - 1))}
                      disabled={currentPageIdx <= 0}
                      className={`${controlCls} px-3 text-xs font-medium disabled:opacity-40 cursor-pointer`}
                    >
                      Prev
                    </button>
                    <span className="font-mono text-xs text-zinc-600 dark:text-zinc-400">
                      {currentPageIdx + 1} / {pages.length}
                    </span>
                    <button
                      onClick={() => setCurrentPageIdx((i) => Math.min(pages.length - 1, i + 1))}
                      disabled={currentPageIdx >= pages.length - 1}
                      className="h-8 px-3 rounded-lg bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-40 cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Control bar (auto-hidden in video fullscreen) */}
        {(!isFullscreen || reading) && (
          <div className="px-3 sm:px-4 py-2.5 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center gap-2 shrink-0">
          {reading ? (
            <>
              <div className="flex items-center gap-1.5 min-w-0">
                <button
                  onClick={() => currentChapterIdx > 0 && selectChapter(chapters[currentChapterIdx - 1])}
                  disabled={currentChapterIdx <= 0}
                  aria-label="Previous chapter"
                  className={`${controlCls} px-2 disabled:opacity-30 cursor-pointer`}
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <select
                  aria-label="Select chapter"
                  value={activeChapter?.id || ''}
                  onChange={(e) => {
                    const found = chapters.find((c) => c.id === e.target.value);
                    if (found) selectChapter(found);
                  }}
                  disabled={chapters.length === 0}
                  className="h-8 px-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs font-mono text-zinc-900 dark:text-white max-w-[260px] cursor-pointer disabled:opacity-50"
                >
                  {chapters.length === 0 && <option value="">No chapters</option>}
                  {chapters.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      Ch. {ch.chapter}
                      {ch.language ? ` · ${ch.language}` : ''}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() =>
                    currentChapterIdx >= 0 &&
                    currentChapterIdx < chapters.length - 1 &&
                    selectChapter(chapters[currentChapterIdx + 1])
                  }
                  disabled={currentChapterIdx < 0 || currentChapterIdx >= chapters.length - 1}
                  aria-label="Next chapter"
                  className={`${controlCls} px-2 disabled:opacity-30 cursor-pointer`}
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <span className="text-xs text-zinc-500 dark:text-zinc-400 font-mono hidden sm:inline ml-1">
                  {pages.length} pages
                  {currentMedia.pageSource ? ` · ${currentMedia.pageSource}` : ''}
                </span>
              </div>

              <div className="ml-auto flex items-center gap-1.5">
                <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                  <button
                    onClick={() => setReaderMode('strip')}
                    aria-label="Vertical strip"
                    className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                      readerMode === 'strip'
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-xs'
                        : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    <AlignJustify className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setReaderMode('single')}
                    aria-label="Single page"
                    className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                      readerMode === 'single'
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-xs'
                        : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    <Square className="w-3.5 h-3.5" />
                  </button>
                </div>

                <select
                  aria-label="Reader width"
                  value={readerWidth}
                  onChange={(e) => setReaderWidth(e.target.value as 'compact' | 'standard' | 'wide')}
                  className="h-8 px-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer"
                >
                  <option value="compact">Narrow</option>
                  <option value="standard">Standard</option>
                  <option value="wide">Wide</option>
                </select>

                <a
                  href={
                    activeChapter
                      ? `/api/manhwa/download/${encodeURIComponent(activeChapter.id)}?title=${encodeURIComponent(
                          currentMedia.title
                        )}&chapter=${encodeURIComponent(activeChapter.chapter)}`
                      : undefined
                  }
                  title="Save this chapter as a .zip file"
                  className={`${controlCls} px-2.5 inline-flex items-center gap-1.5 text-xs font-medium ${
                    activeChapter && pages.length > 0 ? 'cursor-pointer' : 'pointer-events-none opacity-40'
                  }`}
                >
                  <Download className="w-3.5 h-3.5" />
                  Save .zip
                </a>

                <CheckToggle checked={loggedConfirm} onChange={markWatched} label="Read" />
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                {isEpisodic && (
                  <>
                    {seasons.length > 1 && (
                      <select
                        aria-label="Select season"
                        value={season}
                        onChange={(e) => {
                          setSeason(Number(e.target.value));
                          setEpisode(1);
                          setIframeKey((k) => k + 1);
                        }}
                        className="h-8 px-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 cursor-pointer"
                      >
                        {seasons.map((s) => (
                          <option key={s.seasonNumber} value={s.seasonNumber}>
                            {s.name} ({s.episodeCount} ep)
                          </option>
                        ))}
                      </select>
                    )}

                    <div className="inline-flex items-center rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 h-8">
                      <button
                        onClick={() => changeEpisode(episode - 1)}
                        disabled={episode <= 1}
                        aria-label="Previous episode"
                        className="h-full px-2 text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <select
                        aria-label="Select episode"
                        value={episode}
                        onChange={(e) => changeEpisode(Number(e.target.value))}
                        className="bg-transparent text-xs font-mono font-medium text-zinc-900 dark:text-white px-1 focus:outline-none cursor-pointer"
                      >
                        {Array.from({ length: Math.min(episodeCount, 200) }, (_, i) => i + 1).map((num) => (
                          <option key={num} value={num} className="bg-white dark:bg-zinc-900">
                            Ep {num}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => changeEpisode(episode + 1)}
                        disabled={episode >= episodeCount}
                        aria-label="Next episode"
                        className="h-full px-2 text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </>
                )}

                <CheckToggle checked={loggedConfirm} onChange={markWatched} label="Watched" />
              </div>

              <div className="ml-auto flex items-center gap-2 min-w-0">
                <span className="hidden lg:inline text-[11px] text-zinc-500 dark:text-zinc-400">
                  ← → change {reading ? 'chapter' : 'episode'}
                </span>
                {!reading && (
                  <span className="hidden xl:inline text-[11px] text-zinc-500 dark:text-zinc-400">
                    Subtitles: use the CC button inside the player.
                  </span>
                )}
                {sourceHealth !== null &&
                  Object.keys(sourceHealth).length > 0 &&
                  Object.values(sourceHealth).every((ok) => ok === false) && (
                    <span
                      title="Your ISP or DNS may be blocking video embed domains. Enable Secure DNS (1.1.1.1 / 8.8.8.8) in your browser or use Cloudflare WARP."
                      className="text-[11px] text-amber-600 dark:text-amber-400"
                    >
                      Sources blocked on this network — enable browser Secure DNS (1.1.1.1) or WARP
                    </span>
                  )}
                {sourceHealth === null && (
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">Checking sources...</span>
                )}
                {downloadNote && (
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{downloadNote}</span>
                )}
                {sandboxedPage && (
                  <span className="text-[11px] text-amber-600 dark:text-amber-400">
                    This page runs in a sandboxed frame. Open the app in a normal tab to play.
                  </span>
                )}

                {visibleServers.length > 1 ? (
                  <div className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-[46vw] sm:max-w-none">
                    {visibleServers.map((srv) => (
                      <button
                        key={srv.id}
                        onClick={() => {
                          setChosenServer(srv.id);
                          setIframeKey((k) => k + 1);
                        }}
                        title={srv.label}
                        className={`h-7 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap border transition-colors cursor-pointer ${
                          srv.id === selectedServer
                            ? 'bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 border-transparent'
                            : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {srv.name}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {visibleServers[0]?.name || 'No source'}
                  </span>
                )}

                {!reading && currentMedia.tmdbId && (
                  <button
                    onClick={startVideoDownload}
                    title="Save this video as an .mp4 file"
                    aria-label="Download this video"
                    className={`${controlCls} px-2 inline-flex items-center justify-center`}
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                )}

                {visibleServers.length > 1 && (
                  <button
                    onClick={() => {
                      const idx = visibleServers.findIndex((s) => s.id === selectedServer);
                      const next = visibleServers[(idx + 1) % visibleServers.length];
                      if (next) {
                        setChosenServer(next.id);
                        setIframeKey((k) => k + 1);
                      }
                    }}
                    title="Try next video source"
                    className={`${controlCls} px-2.5 inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 cursor-pointer`}
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span className="hidden sm:inline">Next source</span>
                  </button>
                )}

                {embedUrl && (
                  <>
                    <button
                      onClick={() => setIframeKey((k) => k + 1)}
                      title="Reload player (use if a source navigated away)"
                      aria-label="Reload player source"
                      className={`${controlCls} px-2 inline-flex items-center justify-center cursor-pointer`}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <a
                      href={embedUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="Open this source in a new tab"
                      aria-label="Open this source in a new tab"
                      className={`${controlCls} px-2 inline-flex items-center justify-center`}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </>
                )}
              </div>
            </>
          )}
          </div>
        )}
      </div>
    </div>
  );
};
