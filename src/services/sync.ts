import { WatchlistItem } from '../types/media';

const SYNC_CODE_KEY = 'eclipse_sync_code_v1';
const MEMBER_ID_KEY = 'eclipse_member_id_v1';
const MEMBER_NAME_KEY = 'eclipse_member_name_v1';
const CODE_PATTERN = /^[a-z0-9-]{4,32}$/;

export interface LeaderboardEntry {
  id: string;
  name: string;
  hours: number;
  episodes: number;
  chapters: number;
  completed: number;
  updatedAt: string;
}

export interface SyncMemberInput {
  id: string;
  name: string;
  hours: number;
  episodes: number;
  chapters: number;
  completed: number;
}

export function getMemberId(): string {
  try {
    const saved = localStorage.getItem(MEMBER_ID_KEY);
    if (saved) return saved;
    const id = Math.random().toString(36).slice(2, 10);
    localStorage.setItem(MEMBER_ID_KEY, id);
    return id;
  } catch {
    return 'local';
  }
}

export function getMemberName(): string {
  try {
    return localStorage.getItem(MEMBER_NAME_KEY) || 'Guest';
  } catch {
    return 'Guest';
  }
}

export function setMemberName(name: string): void {
  try {
    const clean = name.trim().slice(0, 24);
    if (clean) localStorage.setItem(MEMBER_NAME_KEY, clean);
    else localStorage.removeItem(MEMBER_NAME_KEY);
  } catch {}
}

export function getSyncCode(): string {
  try {
    const saved = localStorage.getItem(SYNC_CODE_KEY);
    if (saved && CODE_PATTERN.test(saved)) return saved;
  } catch {}
  return '';
}

export function setSyncCode(code: string): void {
  try {
    if (code) localStorage.setItem(SYNC_CODE_KEY, code);
    else localStorage.removeItem(SYNC_CODE_KEY);
  } catch {}
}

export function isValidSyncCode(code: string): boolean {
  return CODE_PATTERN.test(code);
}

/** A short readable code, easy to type on a phone. */
export function makeSyncCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

/** Keep the newer copy of each title. */
export function mergeWatchlists(local: WatchlistItem[], remote: WatchlistItem[]): WatchlistItem[] {
  const map = new Map<string, WatchlistItem>();
  for (const item of [...local, ...remote]) {
    if (!item?.mediaId || !item.media) continue;
    const prev = map.get(item.mediaId);
    if (!prev) {
      map.set(item.mediaId, item);
      continue;
    }
    const prevTime = Date.parse(prev.lastWatched || '') || 0;
    const nextTime = Date.parse(item.lastWatched || '') || 0;
    if (nextTime >= prevTime) map.set(item.mediaId, item);
  }
  return [...map.values()].sort(
    (a, b) => (Date.parse(b.lastWatched || '') || 0) - (Date.parse(a.lastWatched || '') || 0)
  );
}

export async function pullSync(code: string): Promise<WatchlistItem[]> {
  const res = await fetch(`/api/sync/${encodeURIComponent(code)}`);
  if (!res.ok) throw new Error('Sync server said no');
  const data = await res.json();
  return Array.isArray(data.items) ? data.items : [];
}

export async function pushSync(
  code: string,
  items: WatchlistItem[],
  member?: SyncMemberInput,
  keepalive = false
): Promise<WatchlistItem[]> {
  const res = await fetch(`/api/sync/${encodeURIComponent(code)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(member ? { items, member } : { items }),
    keepalive,
  });
  if (!res.ok) throw new Error('Sync server said no');
  const data = await res.json();
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchLeaderboard(code: string): Promise<LeaderboardEntry[]> {
  const res = await fetch(`/api/sync/${encodeURIComponent(code)}/leaderboard`);
  if (!res.ok) throw new Error('Leaderboard not found');
  const data = await res.json();
  return Array.isArray(data.entries) ? data.entries : [];
}

export interface NetworkInfo {
  port: number;
  localUrl: string;
  lanUrls: string[];
  dataDir: string;
}

export async function fetchNetworkInfo(): Promise<NetworkInfo | null> {
  try {
    const res = await fetch('/api/network-info');
    if (!res.ok) return null;
    return (await res.json()) as NetworkInfo;
  } catch {
    return null;
  }
}

export interface LocalBackupState {
  exists: boolean;
  watchlist?: WatchlistItem[];
  theme?: 'light' | 'dark';
  syncCode?: string;
  memberName?: string;
  updatedAt?: string;
}

export async function fetchLocalState(): Promise<LocalBackupState | null> {
  try {
    const res = await fetch('/api/local-state');
    if (!res.ok) return null;
    return (await res.json()) as LocalBackupState;
  } catch {
    return null;
  }
}

export async function saveLocalState(
  state: {
    watchlist: WatchlistItem[];
    theme: 'light' | 'dark';
    syncCode: string;
    memberName: string;
  },
  keepalive = false
): Promise<void> {
  try {
    await fetch('/api/local-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
      keepalive,
    });
  } catch {}
}

export interface OtaUpdateStatus {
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

export async function fetchUpdateStatus(fresh = false): Promise<OtaUpdateStatus | null> {
  try {
    const res = await fetch(fresh ? '/api/update/status?fresh=1' : '/api/update/status');
    if (!res.ok) return null;
    return (await res.json()) as OtaUpdateStatus;
  } catch {
    return null;
  }
}

export async function triggerOtaUpdate(): Promise<OtaUpdateStatus | null> {
  const res = await fetch('/api/update/apply', { method: 'POST' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || 'Could not start update.');
  }
  return (await res.json()) as OtaUpdateStatus;
}
