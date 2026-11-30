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

// 失败时还必须记得是「哪一步」失败的：安装失败和联网检查失败给用户的句子不同，
// 而它们共用同一个 `failed` 状态。
export type UpdateFailedAction = '' | 'status' | 'check' | 'install' | 'rollback';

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
  failedAction: UpdateFailedAction;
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
  failedAction: '',
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function updateAfterStatus(state: UpdateState, data: any, running: string): UpdateState {
  if (!data?.ok) {
    return { ...state, status: 'failed', reason: text(data?.reason) || 'io', failedAction: 'status' };
  }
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
    failedAction: '',
  };
}

export function updateChecking(state: UpdateState): UpdateState {
  return { ...state, status: 'checking', reason: '', failedAction: '' };
}

export function updateAfterCheck(state: UpdateState, data: any): UpdateState {
  if (!data?.ok) {
    return { ...state, status: 'failed', reason: text(data?.reason) || 'network', failedAction: 'check' };
  }
  return {
    ...state,
    status: data.available ? 'available' : 'current',
    current: text(data.currentVersion) || state.current,
    latest: text(data.latestVersion),
    notes: text(data.notes),
    checkedAt: Number.isFinite(data.checkedAt) ? data.checkedAt : state.checkedAt,
    reason: '',
    failedAction: '',
  };
}

export function updateInstalling(state: UpdateState): UpdateState {
  return { ...state, status: 'installing', reason: '', failedAction: '' };
}

export function updateAfterInstall(state: UpdateState, data: any): UpdateState {
  if (!data?.ok) {
    return { ...state, status: 'failed', reason: text(data?.reason) || 'io', failedAction: 'install' };
  }
  const installed = text(data.installedVersion) || state.latest;
  return {
    ...state,
    status: 'installed',
    current: installed,
    latest: installed,
    backupVersion: text(data.backupVersion) || state.backupVersion,
    reason: '',
    failedAction: '',
  };
}

export function updateRollingBack(state: UpdateState): UpdateState {
  return { ...state, status: 'rolling-back', reason: '', failedAction: '' };
}

export function updateAfterRollback(state: UpdateState, data: any): UpdateState {
  if (!data?.ok) {
    return { ...state, status: 'failed', reason: text(data?.reason) || 'io', failedAction: 'rollback' };
  }
  const restored = text(data.restoredVersion) || state.backupVersion;
  return {
    ...state,
    status: state.latest && state.latest !== restored ? 'available' : 'current',
    current: restored,
    reason: '',
    failedAction: '',
  };
}
