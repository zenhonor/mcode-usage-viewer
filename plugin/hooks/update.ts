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

// 版本字符串可能带 `v` 前缀或首尾空白；比较前统一，否则 `v0.2.0` 与 `0.2.0` 会被当成两个版本。
export function normalizeVersion(value: unknown): string {
  const raw = text(value).trim();
  return /^[vV]/.test(raw) ? raw.slice(1).trim() : raw;
}

const VERSION_SHAPE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

// 只认像版本号的字符串。宿主给不出可比较的值时宁可沉默，也不要凭它提示「待重启」。
export function isVersionLike(value: unknown): boolean {
  return VERSION_SHAPE.test(normalizeVersion(value));
}

export function versionsDiffer(a: unknown, b: unknown): boolean {
  const left = normalizeVersion(a);
  const right = normalizeVersion(b);
  return isVersionLike(left) && isVersionLike(right) && left !== right;
}

export function updateAfterStatus(state: UpdateState, data: any, running: string): UpdateState {
  if (!data?.ok) {
    return { ...state, status: 'failed', reason: text(data?.reason) || 'io', failedAction: 'status' };
  }
  const current = normalizeVersion(data.currentVersion) || state.current;
  const latest = text(data.latest?.version);
  const available = Boolean(data.available);
  // 服务进程启动时读到的版本优先：它是「现在真正在跑的那份代码」。宿主注入的版本只做兜底，
  // 因为它在部分宿主版本里与清单版本不一致，会让状态条永远显示「待重启」。
  const runningVersion = normalizeVersion(data.runningVersion) || normalizeVersion(running);
  return {
    ...state,
    status: available ? 'available' : versionsDiffer(current, runningVersion) ? 'installed' : 'current',
    current,
    running: runningVersion,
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
