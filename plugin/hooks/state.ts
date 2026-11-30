import { defineState } from '@minimax/mcode-plugin-extension';

import { EMPTY_UPDATE } from './update';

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
  update: { default: { ...EMPTY_UPDATE } },
});

declare module '@minimax/mcode-plugin-extension' {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}
