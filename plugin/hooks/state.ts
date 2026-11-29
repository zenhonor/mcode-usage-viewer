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
  // 由 `session.model` 在激活时算出的 provider 标识（`minimax` / `custom_provider:zai` …）。
  // 绘图只能读 state，不能读 `ctx.session`，所以详情页判断「是否显示 MiniMax Key 表单」要靠它。
  provider: { default: '' },
});

declare module '@minimax/mcode-plugin-extension' {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}
