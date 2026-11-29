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
});

declare module '@minimax/mcode-plugin-extension' {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}
