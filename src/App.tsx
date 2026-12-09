import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { MediaCategory, MediaItem, WatchlistItem, WatchStatus, UserStats } from './types/media';
import { fetchCatalog } from './services/api';
import {
  getStoredTheme,
  setStoredTheme,
  getStoredWatchlist,
  setStoredWatchlist,
  checkAndUpdateStreak,
  calculateUserStats,
  getKnownTotal,
  normaliseWatchItem,
} from './services/storage';
import {
  getSyncCode,
  setSyncCode as saveSyncCode,
  mergeWatchlists,
  pullSync,
  pushSync,
  fetchLeaderboard,
  getMemberId,
  getMemberName,
  setMemberName as saveMemberName,
  LeaderboardEntry,
  SyncMemberInput,
} from './services/sync';
import { SyncPanel } from './components/SyncPanel';
import { Navbar } from './components/Navbar';
import { HeroZone } from './components/HeroZone';
import { InfinityMatrix } from './components/InfinityMatrix';
import { PlayerModal } from './components/PlayerModal';
import { MediaDetailModal } from './components/MediaDetailModal';
import { CommandPalette } from './components/CommandPalette';
import { WatchlistDrawer } from './components/WatchlistDrawer';
import { ToastContainer, ToastMessage } from './components/Toast';

export default function App() {
  // Theme state (clean Light / Dark)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getStoredTheme());

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    setStoredTheme(theme);
  }, [theme]);

  // Catalog state (100% live from Express -> TMDB / AniList / MangaDex)
  const [activeCategory, setActiveCategory] = useState<MediaCategory>('all');
  // Indian regional language for the India tab (TMDB original-language code).
  const [indiaLanguage, setIndiaLanguage] = useState<string>('all');
  const [catalogItems, setCatalogItems] = useState<MediaItem[]>([]);
  const [page, setPage] = useState<number>(1);
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // Watchlist & Stats
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>(() =>
    getStoredWatchlist().map(normaliseWatchItem)
  );
  const [streakDays] = useState<number>(() => checkAndUpdateStreak());
  const stats = useMemo<UserStats>(
    () => calculateUserStats(watchlist, streakDays),
    [watchlist, streakDays]
  );

  // Modals & Drawers
  const [playerState, setPlayerState] = useState<{
    media: MediaItem;
    season?: number;
    episode?: number;
    chapterId?: string;
  } | null>(null);
  const [detailMedia, setDetailMedia] = useState<MediaItem | null>(null);
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [isLibraryOpen, setIsLibraryOpen] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Library sync with other people (one shared code)
  const [syncCode, setSyncCodeState] = useState<string>(() => getSyncCode());
  const [isSyncOpen, setIsSyncOpen] = useState<boolean>(false);
  const [syncBusy, setSyncBusy] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string>('');
  const [memberId] = useState<string>(() => getMemberId());
  const [memberName, setMemberNameState] = useState<string>(() => getMemberName());
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [leaderboardBusy, setLeaderboardBusy] = useState<boolean>(false);
  const syncHoldRef = React.useRef<boolean>(false);
  const syncTimerRef = React.useRef<number | null>(null);

  // Global Cmd+K / Ctrl+K search shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Fetch catalog whenever activeCategory changes
  useEffect(() => {
    let cancelled = false;
    setLoadingCatalog(true);
    setCatalogError(null);
    setPage(1);

    fetchCatalog(activeCategory, 1, indiaLanguage)
      .then((res) => {
        if (!cancelled) {
          setCatalogItems(res.items || []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCatalogError('Unable to reach media sources right now. Please try refreshing.');
          setCatalogItems([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingCatalog(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeCategory, indiaLanguage]);

  const handleLoadMore = useCallback(async () => {
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const res = await fetchCatalog(activeCategory, nextPage, indiaLanguage);
      setCatalogItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        const additions = (res.items || []).filter((i) => !seen.has(i.id));
        return [...prev, ...additions];
      });
      setPage(nextPage);
    } catch {
      // ignore transient pagination errors
    } finally {
      setLoadingMore(false);
    }
  }, [activeCategory, page, indiaLanguage]);

  const showToast = useCallback((title: string, description?: string) => {
    const id = Math.random().toString(36).slice(2, 9);
    setToasts((prev) => [...prev.slice(-2), { id, title, description }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // My own numbers for the leaderboard
  const buildMember = useCallback(
    (): SyncMemberInput => ({
      id: memberId,
      name: memberName,
      hours: stats.totalHoursWatched,
      episodes: stats.episodesWatched,
      chapters: stats.chaptersRead,
      completed: stats.completedCount,
    }),
    [memberId, memberName, stats]
  );

  const loadLeaderboard = useCallback(async () => {
    if (!syncCode) {
      setLeaderboard([]);
      return;
    }
    setLeaderboardBusy(true);
    try {
      setLeaderboard(await fetchLeaderboard(syncCode));
    } catch {
      // Keep the last list on a network error.
    } finally {
      setLeaderboardBusy(false);
    }
  }, [syncCode]);

  // Refresh the leaderboard when the panel opens
  useEffect(() => {
    if (isSyncOpen) loadLeaderboard();
  }, [isSyncOpen, loadLeaderboard]);

  // Pull the shared library when a code is set
  useEffect(() => {
    if (!syncCode) return;
    let cancelled = false;
    syncHoldRef.current = true;
    setSyncBusy(true);
    pullSync(syncCode)
      .then((remote) => {
        if (cancelled) return;
        setWatchlist((local) => {
          const merged = mergeWatchlists(local, remote);
          setStoredWatchlist(merged);
          return merged;
        });
        setSyncMessage(`Ready. ${remote.length} title(s) in this code.`);
      })
      .catch(() => {
        if (!cancelled) setSyncMessage('Could not reach the sync server.');
      })
      .finally(() => {
        if (!cancelled) setSyncBusy(false);
        setTimeout(() => {
          syncHoldRef.current = false;
        }, 400);
      });
    return () => {
      cancelled = true;
    };
  }, [syncCode]);

  // Send local changes up after a short pause
  useEffect(() => {
    if (!syncCode || syncHoldRef.current) return;
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      pushSync(syncCode, watchlist, buildMember())
        .then(() => {
          setSyncMessage(`Synced at ${new Date().toLocaleTimeString()}`);
          loadLeaderboard();
        })
        .catch(() => setSyncMessage('Could not reach the sync server.'));
    }, 1500);
    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    };
  }, [watchlist, syncCode, buildMember, loadLeaderboard]);

  const handleSaveSyncCode = useCallback(
    (code: string) => {
      saveSyncCode(code);
      setSyncCodeState(code);
      setSyncMessage(code ? 'Sync is on. Changes go up automatically.' : '');
    },
    []
  );

  const handleSyncNow = useCallback(async () => {
    if (!syncCode) return;
    setSyncBusy(true);
    try {
      const remote = await pushSync(syncCode, watchlist, buildMember());
      setWatchlist((local) => {
        const merged = mergeWatchlists(local, remote);
        setStoredWatchlist(merged);
        return merged;
      });
      setSyncMessage(`Synced at ${new Date().toLocaleTimeString()}`);
      loadLeaderboard();
    } catch {
      setSyncMessage('Could not reach the sync server.');
    } finally {
      setSyncBusy(false);
    }
  }, [syncCode, watchlist, buildMember, loadLeaderboard]);

  const handleSaveMemberName = useCallback((name: string) => {
    saveMemberName(name);
    setMemberNameState(name || 'Guest');
  }, []);

  const handleStopSync = useCallback(() => {
    saveSyncCode('');
    setSyncCodeState('');
    setSyncMessage('Sync is off. Your library stays on this device.');
  }, []);

  const handleSaveWatchlist = useCallback(
    (item: WatchlistItem) => {
      setWatchlist((prev) => {
        const idx = prev.findIndex((w) => w.mediaId === item.mediaId);
        const updated =
          idx !== -1
            ? [item, ...prev.filter((_, i) => i !== idx)]
            : [item, ...prev];
        setStoredWatchlist(updated);
        return updated;
      });
      showToast('Saved to Library', item.media.title);
    },
    [showToast]
  );

  const handleRemoveFromWatchlist = useCallback(
    (mediaId: string) => {
      setWatchlist((prev) => {
        const found = prev.find((w) => w.mediaId === mediaId);
        const updated = prev.filter((w) => w.mediaId !== mediaId);
        setStoredWatchlist(updated);
        if (found) showToast('Removed from Library', found.media.title);
        return updated;
      });
    },
    [showToast]
  );

  const handleToggleWatchlist = useCallback(
    (media: MediaItem, forceStatus?: WatchStatus) => {
      setWatchlist((prev) => {
        const existing = prev.find((w) => w.mediaId === media.id);
        if (existing && !forceStatus) {
          const updated = prev.filter((w) => w.mediaId !== media.id);
          setStoredWatchlist(updated);
          showToast('Removed from Library', media.title);
          return updated;
        }
        const total = getKnownTotal(media);
        const entry: WatchlistItem = {
          mediaId: media.id,
          media,
          status: forceStatus || 'watching',
          progress: existing?.progress ?? 0,
          season: existing?.season ?? 1,
          total: total || Math.max(existing?.progress ?? 0, 1),
          lastWatched: new Date().toISOString(),
        };
        const updated = [entry, ...prev.filter((w) => w.mediaId !== media.id)];
        setStoredWatchlist(updated);
        showToast('Added to Library', media.title);
        return updated;
      });
    },
    [showToast]
  );

  const handleUpdateProgress = useCallback(
    (mediaId: string, delta: number, absoluteProgress?: number, season?: number, fallbackMedia?: MediaItem) => {
      setWatchlist((prev) => {
        const idx = prev.findIndex((w) => w.mediaId === mediaId);
        const existing = idx !== -1 ? prev[idx] : null;
        const media = existing?.media || fallbackMedia || catalogItems.find((m) => m.id === mediaId);
        if (!media) return prev;

        // 0 here means the source did not say how many episodes there are. Then
        // the counter must not stop at 1 and fake a completion.
        const knownTotal = getKnownTotal(media);
        let nextProgress =
          typeof absoluteProgress === 'number'
            ? Math.max(0, Math.floor(absoluteProgress))
            : Math.max(0, (existing?.progress ?? 0) + delta);
        if (knownTotal > 0) nextProgress = Math.min(knownTotal, nextProgress);

        const isCompleted = knownTotal > 0 && nextProgress >= knownTotal;
        const updatedItem: WatchlistItem = {
          mediaId,
          media,
          status: isCompleted
            ? 'completed'
            : nextProgress > 0
            ? 'watching'
            : existing?.status || 'watching',
          progress: nextProgress,
          season: season ?? existing?.season ?? 1,
          total: knownTotal > 0 ? knownTotal : Math.max(nextProgress, 1),
          score: existing?.score,
          notes: existing?.notes,
          lastWatched: new Date().toISOString(),
          completedAt: isCompleted ? new Date().toISOString() : existing?.completedAt,
        };

        const updated = [updatedItem, ...prev.filter((w) => w.mediaId !== mediaId)];
        setStoredWatchlist(updated);
        return updated;
      });
    },
    [catalogItems]
  );

  const handlePlayMedia = useCallback(
    (media: MediaItem, season = 1, episode = 1, chapterId?: string) => {
      setPlayerState({ media, season, episode, chapterId });
    },
    []
  );

  // Pick a clean hero spotlight with a real backdrop
  const featuredItem = useMemo(() => {
    return (
      catalogItems.find((item) => Boolean(item.backdrop && item.description)) ||
      catalogItems[0] ||
      null
    );
  }, [catalogItems]);

  return (
    <div className="min-h-screen bg-white dark:bg-zinc-950 text-zinc-950 dark:text-zinc-50 flex flex-col transition-colors">
      <Navbar
        activeCategory={activeCategory}
        onSelectCategory={setActiveCategory}
        onOpenSearch={() => setIsSearchOpen(true)}
        onOpenLibrary={() => setIsLibraryOpen(true)}
        watchlistCount={watchlist.length}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        indiaLanguage={indiaLanguage}
        onSelectIndiaLanguage={setIndiaLanguage}
        onOpenSync={() => setIsSyncOpen(true)}
        syncOn={Boolean(syncCode)}
      />

      <main className="flex-1 pb-16">
        <HeroZone
          activeCategory={activeCategory}
          watchlist={watchlist}
          featuredItem={featuredItem}
          loading={loadingCatalog}
          onPlayMedia={handlePlayMedia}
          onOpenDetails={setDetailMedia}
          onUpdateProgress={(id, delta) => handleUpdateProgress(id, delta)}
        />

        {catalogError && (
          <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 py-4">
            <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-xs text-zinc-600 dark:text-zinc-300">
              {catalogError}
            </div>
          </div>
        )}

        <InfinityMatrix
          items={catalogItems}
          watchlist={watchlist}
          activeCategory={activeCategory}
          loading={loadingCatalog}
          loadingMore={loadingMore}
          onLoadMore={handleLoadMore}
          onPlayMedia={handlePlayMedia}
          onOpenDetails={setDetailMedia}
          onToggleWatchlist={handleToggleWatchlist}
        />
      </main>

      <footer className="border-t border-zinc-200 dark:border-zinc-800 py-8 px-4 sm:px-6 lg:px-8">
        <div className="max-w-[1400px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-zinc-500 dark:text-zinc-400">
          <div className="font-medium text-zinc-700 dark:text-zinc-300">
            Eclipse Stream
          </div>
          <div className="flex items-center gap-6">
            <button
              onClick={() => setIsSearchOpen(true)}
              className="hover:text-zinc-950 dark:hover:text-white transition-colors cursor-pointer"
            >
              Search
            </button>
            <button
              onClick={() => setIsLibraryOpen(true)}
              className="hover:text-zinc-950 dark:hover:text-white transition-colors cursor-pointer"
            >
              Library
            </button>
            <button
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="hover:text-zinc-950 dark:hover:text-white transition-colors cursor-pointer"
            >
              {theme === 'dark' ? 'Light Theme' : 'Dark Theme'}
            </button>
          </div>
        </div>
      </footer>

      {playerState && (
        <PlayerModal
          media={playerState.media}
          initialSeason={playerState.season}
          initialEpisode={playerState.episode}
          initialChapterId={playerState.chapterId}
          onClose={() => setPlayerState(null)}
          onUpdateProgress={(mediaId, prog, s) =>
            handleUpdateProgress(mediaId, 0, prog, s, playerState.media)
          }
        />
      )}

      {detailMedia && (
        <MediaDetailModal
          media={detailMedia}
          watchlistItem={watchlist.find((w) => w.mediaId === detailMedia.id)}
          onClose={() => setDetailMedia(null)}
          onSelectMedia={setDetailMedia}
          onPlayMedia={handlePlayMedia}
          onSaveWatchlist={handleSaveWatchlist}
          onRemoveFromWatchlist={handleRemoveFromWatchlist}
        />
      )}

      <CommandPalette
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        onPlayMedia={handlePlayMedia}
        onOpenDetails={setDetailMedia}
        onSelectCategory={setActiveCategory}
      />

      <WatchlistDrawer
        isOpen={isLibraryOpen}
        onClose={() => setIsLibraryOpen(false)}
        watchlist={watchlist}
        stats={stats}
        onPlayMedia={handlePlayMedia}
        onOpenDetails={setDetailMedia}
        onUpdateProgress={(id, delta) => handleUpdateProgress(id, delta)}
        onRemoveItem={handleRemoveFromWatchlist}
      />

      <SyncPanel
        isOpen={isSyncOpen}
        onClose={() => setIsSyncOpen(false)}
        code={syncCode}
        name={memberName}
        busy={syncBusy}
        message={syncMessage}
        entries={leaderboard}
        myId={memberId}
        onSaveCode={handleSaveSyncCode}
        onSaveName={handleSaveMemberName}
        onSyncNow={handleSyncNow}
        onStop={handleStopSync}
        onRefreshLeaderboard={loadLeaderboard}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
