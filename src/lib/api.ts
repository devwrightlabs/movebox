import type {
  BoxRecord,
  BoxStatus,
  ChecklistItemRecord,
  ConditionProofRecord,
  DeclutterItemRecord,
  MoverBoxView,
  PassTierId,
  PegPayQuoteResponse,
  PriorityTagId,
  RoomName,
  ShareLinkRecord,
  ShareRole,
  UserProfile,
} from '../../shared/types';

const TOKEN_STORAGE_KEY = 'movebox_session_token';
const OFFLINE_MANIFEST_KEY = 'movebox_offline_manifest_v1';

export function getStoredSessionToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredSessionToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

/**
 * Storage key for one user's offline manifest, so two accounts on the same
 * device never read each other's cached boxes. The old shared key is never
 * read, because its boxes cannot be attributed to one account, and it is
 * deleted whenever the cache is touched.
 */
export function offlineManifestKey(userId: string): string {
  return OFFLINE_MANIFEST_KEY + ':' + encodeURIComponent(userId);
}

function removeLegacySharedManifest() {
  try {
    localStorage.removeItem(OFFLINE_MANIFEST_KEY);
  } catch {
    // ignore storage errors
  }
}

export function saveOfflineManifest(userId: string, boxes: BoxRecord[]) {
  removeLegacySharedManifest();
  if (!userId) return;
  try {
    localStorage.setItem(
      offlineManifestKey(userId),
      JSON.stringify({ updatedAt: new Date().toISOString(), boxes }),
    );
  } catch {
    // ignore quota errors
  }
}

export function loadOfflineManifest(userId: string): { updatedAt: string; boxes: BoxRecord[] } | null {
  removeLegacySharedManifest();
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(offlineManifestKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { updatedAt?: string; boxes?: BoxRecord[] };
    if (!Array.isArray(parsed.boxes)) return null;
    return { updatedAt: parsed.updatedAt || '', boxes: parsed.boxes };
  } catch {
    return null;
  }
}

/**
 * On sign-out, remove every cached offline manifest on this device (the old
 * shared key and every per-user key), so no account's boxes stay cached after
 * signing out on a shared phone.
 */
export function clearOfflineManifests() {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key === OFFLINE_MANIFEST_KEY || key.startsWith(OFFLINE_MANIFEST_KEY + ':'))) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const token = getStoredSessionToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.code);
  }
  return data as T;
}

export async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function compressImageFile(file: File, maxDim = 1200, quality = 0.82): Promise<{ base64: string; contentType: string; sha256: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image'));
      el.src = objectUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const base64 = dataUrl.split(',')[1] || '';
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const sha256 = await sha256Bytes(bytes);
    return { base64, contentType: 'image/jpeg', sha256 };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function downloadProtectedFile(path: string, filename: string): Promise<void> {
  const headers = new Headers();
  const token = getStoredSessionToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(path, { headers, credentials: 'include' });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const api = {
  signInWithPi: (accessToken: string) =>
    apiFetch<{ user: UserProfile; sessionToken: string }>('/api/auth/pi', {
      method: 'POST',
      body: JSON.stringify({ accessToken }),
    }),
  getMe: () => apiFetch<{ authenticated?: boolean; user?: UserProfile | null }>('/api/auth/me'),
  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  updateMoveSettings: (patch: { moveDate?: string | null; moveTitle?: string }) =>
    apiFetch<{ user: UserProfile }>('/api/me/move', { method: 'PATCH', body: JSON.stringify(patch) }),

  uploadPhoto: (payload: { base64: string; contentType: string }) =>
    apiFetch<{ key: string; url: string; sha256: string; contentType: string; bytes: number }>('/api/photos', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listBoxes: (params?: { q?: string; room?: string; priority?: string; status?: string }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.room && params.room !== 'all') sp.set('room', params.room);
    if (params?.priority && params.priority !== 'all') sp.set('priority', params.priority);
    if (params?.status && params.status !== 'all') sp.set('status', params.status);
    const qs = sp.toString();
    return apiFetch<{ boxes: BoxRecord[] }>(`/api/boxes${qs ? '?' + qs : ''}`);
  },
  createBox: (payload: {
    boxCode?: string;
    room: RoomName;
    items: string[];
    priorities: PriorityTagId[];
    isHeavy?: boolean;
    notes?: string;
    storageUnit?: string;
    photoKey?: string | null;
    photoSha256?: string | null;
  }) => apiFetch<{ box: BoxRecord }>('/api/boxes', { method: 'POST', body: JSON.stringify(payload) }),
  updateBox: (id: string, patch: Partial<{ room: RoomName; items: string[]; priorities: PriorityTagId[]; isHeavy: boolean; status: BoxStatus; notes: string; storageUnit: string }>) =>
    apiFetch<{ box: BoxRecord }>(`/api/boxes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteBox: (id: string) => apiFetch<{ ok: boolean }>(`/api/boxes/${id}`, { method: 'DELETE' }),

  listShareLinks: () => apiFetch<{ links: ShareLinkRecord[] }>('/api/share-links'),
  createShareLink: (payload: { role: ShareRole; allowCheckoff: boolean; label?: string }) =>
    apiFetch<{ link: ShareLinkRecord }>('/api/share-links', { method: 'POST', body: JSON.stringify(payload) }),
  revokeShareLink: (id: string) => apiFetch<{ ok: boolean }>(`/api/share-links/${id}`, { method: 'DELETE' }),

  getGuestShare: (token: string) =>
    apiFetch<{
      role: ShareRole;
      allowCheckoff: boolean;
      label: string;
      moveTitle: string;
      moveDate: string | null;
      ownerUsername: string;
      boxes: Array<MoverBoxView | BoxRecord>;
    }>(`/api/share/${encodeURIComponent(token)}`),
  updateGuestBoxStatus: (token: string, boxId: string, status: BoxStatus) =>
    apiFetch<{ box: MoverBoxView | BoxRecord }>(`/api/share/${encodeURIComponent(token)}/boxes/${encodeURIComponent(boxId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),
  getPeekBox: (token: string, boxCode: string) =>
    apiFetch<{ role: ShareRole; moveTitle: string; box: MoverBoxView | BoxRecord }>(
      `/api/peek/${encodeURIComponent(token)}/${encodeURIComponent(boxCode)}`,
    ),

  listClaims: () => apiFetch<{ proofs: ConditionProofRecord[] }>('/api/claims'),
  createClaimProof: (payload: {
    boxCode?: string;
    itemName: string;
    declaredValuePi: number;
    preNotes?: string;
    prePhotoKey?: string | null;
    prePhotoSha256: string;
  }) => apiFetch<{ proof: ConditionProofRecord }>('/api/claims', { method: 'POST', body: JSON.stringify(payload) }),
  logDamage: (id: string, payload: { postNotes: string; postPhotoKey?: string | null; postPhotoSha256?: string | null }) =>
    apiFetch<{ proof: ConditionProofRecord }>(`/api/claims/${id}/damage`, { method: 'POST', body: JSON.stringify(payload) }),

  getChecklist: () => apiFetch<{ items: ChecklistItemRecord[]; declutter: DeclutterItemRecord[] }>('/api/checklist'),
  toggleChecklistItem: (id: string, completed: boolean) =>
    apiFetch<{ item: ChecklistItemRecord }>(`/api/checklist/${id}`, { method: 'PATCH', body: JSON.stringify({ completed }) }),
  createDeclutterItem: (payload: { title: string; room: RoomName; estimatedPi: number }) =>
    apiFetch<{ item: DeclutterItemRecord }>('/api/declutter', { method: 'POST', body: JSON.stringify(payload) }),
  updateDeclutterStatus: (id: string, status: DeclutterItemRecord['status']) =>
    apiFetch<{ item: DeclutterItemRecord }>(`/api/declutter/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),

  getPassQuotes: () => apiFetch<PegPayQuoteResponse>('/api/pass/quotes'),
  approvePassPayment: (paymentId: string, tier: PassTierId) =>
    apiFetch<{ ok: boolean }>('/api/pass/approve', { method: 'POST', body: JSON.stringify({ paymentId, tier }) }),
  completePassPayment: (paymentId: string, txid: string, tier: PassTierId) =>
    apiFetch<{ ok: boolean; user: UserProfile }>('/api/pass/complete', { method: 'POST', body: JSON.stringify({ paymentId, txid, tier }) }),
};
