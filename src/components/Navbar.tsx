import React from 'react';
import { MediaCategory } from '../types/media';
import { Search, Bookmark, Sun, Moon, Users, Download } from 'lucide-react';
import { INDIA_LANGUAGES } from '../data/languages';

interface NavbarProps {
  activeCategory: MediaCategory;
  onSelectCategory: (cat: MediaCategory) => void;
  onOpenSearch: () => void;
  onOpenLibrary: () => void;
  watchlistCount: number;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  indiaLanguage: string;
  onSelectIndiaLanguage: (code: string) => void;
  onOpenSync: () => void;
  syncOn: boolean;
  onOpenUpdate: () => void;
  updateAvailable: boolean;
}

const NAV_ITEMS: { id: MediaCategory; label: string }[] = [
  { id: 'all', label: 'Discover' },
  { id: 'movies', label: 'Movies' },
  { id: 'series', label: 'Series' },
  { id: 'anime', label: 'Anime' },
  { id: 'manga', label: 'Manga' },
  { id: 'manhwa', label: 'Manhwa' },
  { id: 'kdrama', label: 'Asian Drama' },
  { id: 'india', label: 'India' },
];

export const Navbar: React.FC<NavbarProps> = ({
  activeCategory,
  onSelectCategory,
  onOpenSearch,
  onOpenLibrary,
  watchlistCount,
  theme,
  onToggleTheme,
  indiaLanguage,
  onSelectIndiaLanguage,
  onOpenSync,
  syncOn,
  onOpenUpdate,
  updateAvailable,
}) => {
  return (
    <header className="sticky top-0 z-40 w-full bg-white/90 dark:bg-zinc-950/90 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-800/90 transition-colors">
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Brand Wordmark + App Icon */}
        <button
          onClick={() => onSelectCategory('all')}
          className="inline-flex items-center gap-2.5 font-heading text-xl font-bold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap shrink-0 cursor-pointer hover:opacity-80 transition-opacity"
        >
          <img
            src="/icon-192.png"
            alt=""
            className="w-7 h-7 rounded-lg object-cover shrink-0 shadow-xs"
          />
          <span>Eclipse</span>
        </button>

        {/* Zone 2: Clean Single-Line Text Navigation */}
        <nav
          aria-label="Primary categories"
          className="flex items-center gap-5 sm:gap-7 overflow-x-auto no-scrollbar h-full min-w-0 flex-1 justify-start sm:justify-center"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeCategory === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectCategory(item.id)}
                className={`relative h-full inline-flex items-center text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isActive
                    ? 'text-zinc-950 dark:text-white'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                {item.label}
                {isActive && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-zinc-950 dark:bg-white" />
                )}
              </button>
            );
          })}

          {activeCategory === 'india' && (
            <select
              aria-label="Select Indian language"
              value={indiaLanguage}
              onChange={(e) => onSelectIndiaLanguage(e.target.value)}
              className="h-8 shrink-0 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-xs font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer"
            >
              {INDIA_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          )}
        </nav>

        {/* Zone 3: Compact Functional Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={onOpenSearch}
            aria-label="Search titles"
            className="inline-flex items-center gap-2 h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700 hover:text-zinc-950 dark:hover:text-white text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Search</span>
            <kbd className="hidden lg:inline font-mono text-[10px] text-zinc-400 dark:text-zinc-500 ml-1">
              ⌘K
            </kbd>
          </button>

          <button
            onClick={onOpenSync}
            aria-label="Sync library with people"
            title={syncOn ? 'Sync is on' : 'Sync library with other people'}
            className={`relative inline-flex items-center justify-center w-9 h-9 rounded-lg border bg-white dark:bg-zinc-900 transition-colors cursor-pointer ${
              syncOn
                ? 'border-emerald-500/60 text-emerald-600 dark:text-emerald-400'
                : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:border-zinc-300 dark:hover:border-zinc-700'
            }`}
          >
            <Users className="w-4 h-4" />
            {syncOn && (
              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500" />
            )}
          </button>

          <button
            onClick={onOpenUpdate}
            aria-label="App updates"
            title={updateAvailable ? 'Update available — click to install' : 'Check for updates'}
            className={`relative inline-flex items-center justify-center h-9 rounded-lg border transition-colors cursor-pointer ${
              updateAvailable
                ? 'px-2.5 gap-1.5 border-emerald-500/60 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-semibold'
                : 'w-9 border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:border-zinc-300 dark:hover:border-zinc-700'
            }`}
          >
            <Download className="w-4 h-4" />
            {updateAvailable && <span className="hidden sm:inline">Update</span>}
            {updateAvailable && (
              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500" />
            )}
          </button>

          <button
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:border-zinc-300 dark:hover:border-zinc-700 transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            onClick={onOpenLibrary}
            className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Bookmark className="w-3.5 h-3.5" />
            <span>Library</span>
            {watchlistCount > 0 && (
              <span className="font-mono opacity-75">{watchlistCount}</span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
};
