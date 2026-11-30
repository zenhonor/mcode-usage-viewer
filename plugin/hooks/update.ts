// Pure transitions for the plugin update card. No context, no clock, no network.

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'installing'
  | 'installed'
  | 'failed'
  | 'rolling-back'
  | 'rolled-back';

export type UpdateState = {
  status: UpdateStatus;
  current: string;
  running: string;
  latest: string;
  notes: string;
  checkedAt: number;
  autoCheck: boolean;
  devMode: boolean;
  backupVersion: string;
  reason: string;
};

export const EMPTY_UPDATE: UpdateState = {
  status: 'idle',
  current: '',
  running: '',
  latest: '',
  notes: '',
  checkedAt: 0,
  autoCheck: true,
  devMode: false,
  backupVersion: '',
  reason: '',
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function updateAfterStatus(state: UpdateState, data: any, running: string): UpdateState {
  if (!data?.ok) return { ...state, status: 'failed', reason: text(data?.reason) || 'io' };
  const current = text(data.currentVersion) || state.current;
  const latest = text(data.latest?.version);
  return {
    ...state,
    status: data.available ? 'available' : current && running && current !== running ? 'installed' : 'current',
    current,
    running: text(running),
    latest,
    notes: text(data.latest?.notes),
    checkedAt: Number.isFinite(data.checkedAt) ? data.checkedAt : state.checkedAt,
    autoCheck: data.autoCheck !== false,
    devMode: Boolean(data.devMode),
    backupVersion: text(data.backup?.version),
    reason: '',
  };
}

export function updateChecking(state: UpdateState): UpdateState {
  return { ...state, status: 'checking', reason: '' };
}

export function updateAfterCheck(state: UpdateState, data: any): UpdateState {
  if (!data?.ok) return { ...state, status: 'failed', reason: text(data?.reason) || 'network' };
  return {
    ...state,
    status: data.available ? 'available' : 'current',
    current: text(data.currentVersion) || state.current,
    latest: text(data.latestVersion),
    notes: text(data.notes),
    checkedAt: Number.isFinite(data.checkedAt) ? data.checkedAt : state.checkedAt,
    reason: '',
  };
}

export function updateInstalling(state: UpdateState): UpdateState {
  return { ...state, status: 'installing', reason: '' };
}

export function updateAfterInstall(state: UpdateState, data: any): UpdateState {
  if (!data?.ok) return { ...state, status: 'failed', reason: text(data?.reason) || 'io' };
  const installed = text(data.installedVersion) || state.latest;
  return {
    ...state,
    status: 'installed',
    current: installed,
    latest: installed,
    backupVersion: text(data.backupVersion) || state.backupVersion,
    reason: '',
  };
}

export function updateRollingBack(state: UpdateState): UpdateState {
  return { ...state, status: 'rolling-back', reason: '' };
}

export function updateAfterRollback(state: UpdateState, data: any): UpdateState {
  if (!data?.ok) return { ...state, status: 'failed', reason: text(data?.reason) || 'io' };
  const restored = text(data.restoredVersion) || state.backupVersion;
  return {
    ...state,
    status: state.latest && state.latest !== restored ? 'available' : 'current',
    current: restored,
    reason: '',
  };
}
