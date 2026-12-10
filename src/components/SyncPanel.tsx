import React, { useState, useEffect } from 'react';
import { X, Copy, Check, RefreshCw, Users, Trophy, Wifi } from 'lucide-react';
import {
  isValidSyncCode,
  makeSyncCode,
  LeaderboardEntry,
  fetchNetworkInfo,
  NetworkInfo,
} from '../services/sync';

interface SyncPanelProps {
  isOpen: boolean;
  onClose: () => void;
  code: string;
  name: string;
  busy: boolean;
  message: string;
  entries: LeaderboardEntry[];
  myId: string;
  onSaveCode: (code: string) => void;
  onSaveName: (name: string) => void;
  onSyncNow: () => void;
  onStop: () => void;
  onRefreshLeaderboard: () => void;
}

/** Share one code to keep the same library and progress on more than one device. */
export const SyncPanel: React.FC<SyncPanelProps> = ({
  isOpen,
  onClose,
  code,
  name,
  busy,
  message,
  entries,
  myId,
  onSaveCode,
  onSaveName,
  onSyncNow,
  onStop,
  onRefreshLeaderboard,
}) => {
  const [draft, setDraft] = useState(code);
  const [nameDraft, setNameDraft] = useState(name);
  const [copied, setCopied] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [netInfo, setNetInfo] = useState<NetworkInfo | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(code);
    setNameDraft(name);
    fetchNetworkInfo().then(setNetInfo);
  }, [isOpen, code, name]);

  if (!isOpen) return null;

  const trimmed = draft.trim().toLowerCase();
  const valid = isValidSyncCode(trimmed);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  const copyLanUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(null), 1500);
    } catch {}
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md my-8 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 h-14 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
            <h2 className="font-heading text-sm font-bold text-zinc-950 dark:text-white">
              Share with people
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close sync"
            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Your name</span>
            <input
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => onSaveName(nameDraft.trim() || 'Guest')}
              maxLength={24}
              placeholder="Guest"
              className="w-full h-10 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Sync code</span>
            <div className="flex items-center gap-2">
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="letters and numbers"
                spellCheck={false}
                className="flex-1 h-10 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-sm font-mono text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
              />
              <button
                onClick={() => setDraft(makeSyncCode())}
                className="h-10 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700 transition-colors cursor-pointer"
              >
                New
              </button>
            </div>
          </label>

          <button
            onClick={() => onSaveCode(trimmed)}
            disabled={!valid || busy}
            className="w-full h-10 rounded-lg bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-40 transition-colors cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {code === trimmed && code ? 'Sync is on' : 'Start sync'}
          </button>

          {code && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Your code</div>
                  <div className="font-mono text-sm font-semibold text-zinc-950 dark:text-white truncate">
                    {code}
                  </div>
                </div>
                <button
                  onClick={copyCode}
                  className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700 transition-colors cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={onSyncNow}
                  disabled={busy}
                  className="flex-1 h-9 rounded-lg border border-zinc-200 dark:border-zinc-800 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                  Sync now
                </button>
                <button
                  onClick={onStop}
                  className="h-9 px-3 rounded-lg text-xs font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors cursor-pointer"
                >
                  Turn off
                </button>
              </div>
            </div>
          )}

          {message && <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{message}</p>}

          {netInfo && netInfo.lanUrls.length > 0 && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-950 dark:text-white">
                <Wifi className="w-3.5 h-3.5 text-emerald-500" />
                <span>Local network &amp; laptop sync</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Open on another device on the same Wi-Fi, or sign in on another local Windows user
                on this laptop with the same sync code. Saved safely across sleep &amp; restarts.
              </p>
              <div className="space-y-1.5">
                {netInfo.lanUrls.map((url) => (
                  <div
                    key={url}
                    className="flex items-center justify-between gap-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1.5 border border-zinc-200/80 dark:border-zinc-800"
                  >
                    <span className="font-mono text-xs text-zinc-800 dark:text-zinc-200 truncate">
                      {url}
                    </span>
                    <button
                      onClick={() => copyLanUrl(url)}
                      className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white shrink-0 cursor-pointer"
                    >
                      {copiedUrl === url ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Leaderboard */}
          {code && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
              <div className="px-3 h-10 flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800">
                <div className="flex items-center gap-2">
                  <Trophy className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                  <span className="text-xs font-semibold text-zinc-950 dark:text-white">
                    Leaderboard
                  </span>
                </div>
                <button
                  onClick={onRefreshLeaderboard}
                  aria-label="Refresh leaderboard"
                  className="p-1 text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>

              {entries.length === 0 ? (
                <div className="px-3 py-4 text-[11px] text-zinc-500 dark:text-zinc-400">
                  No one has synced yet. Mark a title as watched to enter.
                </div>
              ) : (
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
                  {entries.slice(0, 20).map((entry, index) => (
                    <li
                      key={entry.id}
                      className={`px-3 py-2.5 flex items-center gap-3 ${
                        entry.id === myId ? 'bg-emerald-50/60 dark:bg-emerald-500/5' : ''
                      }`}
                    >
                      <span className="font-mono text-xs font-bold text-zinc-400 dark:text-zinc-500 w-5 text-right">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-zinc-950 dark:text-white truncate">
                          {entry.name}
                          {entry.id === myId && (
                            <span className="ml-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                              you
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-zinc-500 dark:text-zinc-400 font-mono">
                          {entry.episodes} ep · {entry.chapters} ch · {entry.completed} done
                        </div>
                      </div>
                      <span className="font-mono text-xs font-bold text-zinc-950 dark:text-white shrink-0">
                        {entry.hours}h
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
