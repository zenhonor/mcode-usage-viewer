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
  // 「有可装的新版」独立于 `status`：失败的检查仍可能留着上次查到的更新包。
  available: boolean;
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
  available: false,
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
  const available = Boolean(data.available);
  return {
    ...state,
    status: available ? 'available' : current && running && current !== running ? 'installed' : 'current',
    current,
    running: text(running),
    latest,
    notes: text(data.latest?.notes),
    checkedAt: Number.isFinite(data.checkedAt) ? data.checkedAt : state.checkedAt,
    autoCheck: data.autoCheck !== false,
    devMode: Boolean(data.devMode),
    available,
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
    available: Boolean(data.available),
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
    // 装上的就是刚刚那个新版：不再提供重复安装。
    available: false,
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
  // 回滚后磁盘版本退回旧版：缓存里的 latest 若仍更新，就又能装了。
  const available = Boolean(state.latest && state.latest !== restored);
  return {
    ...state,
    status: available ? 'available' : 'current',
    current: restored,
    available,
    reason: '',
    failedAction: '',
  };
}
