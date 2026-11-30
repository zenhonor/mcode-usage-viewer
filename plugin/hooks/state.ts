import { defineState } from '@minimax/mcode-plugin-extension';

export const state = defineState({
  hud: {
    default: {
      status: 'idle',
      totals: null,
      quota: null,
      note: '',
      quotaNote: '',
    },
  },
  keyInput: { default: '' },
  // Masked hint (`sk-cp-…1234`) from `get_config`; the pane never stores or draws the key itself.
  keyHint: { default: '' },
  // `session.start` 写入的 `provider/model`：详情页要显示模型，而绘图读不到 `ctx.session`。
  model: { default: '' },
  // 当前卡片归属的 provider（`minimax` / `custom_provider:zai` …）：激活时先按 `session.model`
  // 写一次，之后每次 `provider_quota` 结果（成功或失败）都会覆盖它。
  // 绘图只能读 state，不能读 `ctx.session`，所以详情页判断「是否显示 MiniMax Key 表单」要靠它。
  provider: { default: '' },
  // 更新卡片：host 要求 `defineState` 的默认值必须是字面量（`{ ...EMPTY_UPDATE }` 会被拒），
  // 所以这里手写一份与 `update.ts` 的 `EMPTY_UPDATE` 相同的字段和取值；改一边要同步另一边。
  update: {
    default: {
      status: 'idle',
      current: '',
      running: '',
      latest: '',
      notes: '',
      checkedAt: 0,
      autoCheck: true,
      devMode: false,
      // 是否有可安装的新版。`status` 会因为一次失败的检查变成 `failed`，但缓存里的新版仍然可装，
      // 所以安装按钮与 `新版` 标签只看这个布尔值。
      available: false,
      backupVersion: '',
      reason: '',
      failedAction: '',
    },
  },
});

declare module '@minimax/mcode-plugin-extension' {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}
