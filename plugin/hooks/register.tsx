import type { Register } from '@minimax/mcode-plugin-extension';
import { Box, Button, Text } from '@minimax/mcode-plugin-extension/ui';

export { state } from './state';

export const register: Register = (on) => {
  // One row of the band above the message box. Every plugin that draws `above-prompt` is a layer
  // of the same band: `await next()` keeps what the plugins after this one drew.
  on('ui.render', { site: 'above-prompt' }, async (ctx, e, next) =>
    Box({
      direction: 'column',
      gap: '1',
      children: [
        Box({
          direction: 'row',
          gap: '2',
          align: 'center',
          children: [
            Text({ size: 'sm', children: `Pressed ${ctx.state.get('count')} times` }),
            // The press redraws the band; the `key` lets a quick second press reach the new one.
            Button({
              key: 'counter',
              label: '会话状态',
              icon: 'plus',
              onPress: async () => {
                await ctx.state.set('count', ctx.state.get('count') + 1);
                await ctx.ui.toast(`Pressed ${ctx.state.get('count')} times`);
                await ctx.prompt.fill({ text: '会话状态: ' });
              },
            }),
          ],
        }),
        await next(),
      ],
    }),
  );
};
