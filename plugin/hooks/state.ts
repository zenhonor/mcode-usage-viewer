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
});

declare module '@minimax/mcode-plugin-extension' {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}
