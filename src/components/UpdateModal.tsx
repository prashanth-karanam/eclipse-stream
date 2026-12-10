import React, { useState, useEffect, useRef } from 'react';
import { X, RefreshCw, Download, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { OtaUpdateStatus, fetchUpdateStatus, triggerOtaUpdate } from '../services/sync';

interface UpdateModalProps {
  isOpen: boolean;
  onClose: () => void;
  status: OtaUpdateStatus | null;
  onStatusChange: (next: OtaUpdateStatus | null) => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  isOpen,
  onClose,
  status,
  onStatusChange,
}) => {
  const [checking, setChecking] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setLocalError(null);
    if (!status) {
      setChecking(true);
      fetchUpdateStatus(true)
        .then(onStatusChange)
        .finally(() => setChecking(false));
    }
  }, [isOpen, status, onStatusChange]);

  if (!isOpen) return null;

  const isBusy =
    checking ||
    reconnecting ||
    status?.state === 'checking' ||
    status?.state === 'updating' ||
    status?.state === 'restarting';

  const handleCheck = async () => {
    setChecking(true);
    setLocalError(null);
    try {
      const next = await fetchUpdateStatus(true);
      onStatusChange(next);
    } finally {
      setChecking(false);
    }
  };

  const waitForRestartAndReload = () => {
    setReconnecting(true);
    if (pollRef.current) window.clearInterval(pollRef.current);
    let attempts = 0;
    pollRef.current = window.setInterval(async () => {
      attempts += 1;
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data?.ok && attempts >= 2) {
            if (pollRef.current) window.clearInterval(pollRef.current);
            window.location.reload();
            return;
          }
        }
      } catch {
        // Server is restarting; keep polling until it binds again.
      }
      if (attempts > 90) {
        if (pollRef.current) window.clearInterval(pollRef.current);
        setReconnecting(false);
        setLocalError('Restart took longer than expected. Reload the app to finish.');
      }
    }, 450);
  };

  const handleApplyUpdate = async () => {
    setLocalError(null);
    try {
      const started = await triggerOtaUpdate();
      if (started) onStatusChange(started);

      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(async () => {
        const next = await fetchUpdateStatus(false);
        if (!next) {
          waitForRestartAndReload();
          return;
        }
        onStatusChange(next);
        if (next.state === 'restarting') {
          waitForRestartAndReload();
        } else if (next.state === 'error' || next.state === 'idle') {
          if (pollRef.current) window.clearInterval(pollRef.current);
        }
      }, 650);
    } catch (err: any) {
      setLocalError(err?.message || 'Could not start update.');
    }
  };

  const currentShort = status?.currentSha ? status.currentSha.slice(0, 7) : 'local';
  const latestShort = status?.latestSha ? status.latestSha.slice(0, 7) : '';

  return (
    <div
      onClick={!isBusy ? onClose : undefined}
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md my-8 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 h-14 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
            <h2 className="font-heading text-sm font-bold text-zinc-950 dark:text-white">
              App Updates
            </h2>
          </div>
          {!isBusy && (
            <button
              onClick={onClose}
              aria-label="Close updates"
              className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2 bg-zinc-50/70 dark:bg-zinc-900/50">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-500 dark:text-zinc-400">Installed version</span>
              <span className="font-mono font-semibold text-zinc-950 dark:text-white">
                {currentShort}
              </span>
            </div>
            {status?.currentMessage && (
              <p className="text-xs text-zinc-600 dark:text-zinc-300 truncate">
                {status.currentMessage}
              </p>
            )}
          </div>

          {status?.supported === false ? (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              On-air updates are enabled when running from the Eclipse Stream app installation.
            </p>
          ) : reconnecting || status?.state === 'updating' || status?.state === 'restarting' ? (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 flex items-center gap-3">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-500 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-950 dark:text-white">
                  {reconnecting
                    ? 'Waiting for updated app to come back online...'
                    : status?.step || 'Applying update...'}
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  The app will reload automatically when ready.
                </div>
              </div>
            </div>
          ) : status?.updateAvailable ? (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  New update available
                </span>
                <span className="font-mono text-emerald-700 dark:text-emerald-400">
                  {latestShort}
                </span>
              </div>
              {status.latestMessage && (
                <p className="text-xs text-zinc-700 dark:text-zinc-200">{status.latestMessage}</p>
              )}
              <button
                onClick={handleApplyUpdate}
                className="w-full h-10 mt-1 rounded-lg bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Update &amp; Relaunch
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
              <span>Eclipse Stream is up to date.</span>
            </div>
          )}

          {(localError || status?.error) && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-3 flex items-start gap-2 text-xs text-red-600 dark:text-red-400">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{localError || status?.error}</span>
            </div>
          )}

          {!isBusy && status?.supported !== false && (
            <button
              onClick={handleCheck}
              className="w-full h-9 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              Check for updates
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
