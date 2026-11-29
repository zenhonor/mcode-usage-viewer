import { expect, find, mount, press, test } from '@minimax/mcode-plugin-extension/testing';

import { register } from './register';

test('counts presses of the band button and fills the composer draft', async () => {
  const site = await mount({ register, site: 'above-prompt' });
  expect(find(site, { text: 'Pressed 0 times' })).toBeDefined();

  await press(site, { label: '会话状态' });
  await press(site, { label: '会话状态' });

  expect(site.state()).toEqual({ count: 2 });
  expect(find(site, { text: 'Pressed 2 times' })).toBeDefined();
  expect(site.effects.map((effect) => effect.type)).toEqual([
    'ui.toast',
    'prompt.fill',
    'ui.toast',
    'prompt.fill',
  ]);
});
