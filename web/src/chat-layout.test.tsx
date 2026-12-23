// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { t } from './i18n';
import { ChatPage } from './pages/Chat';
import type { Ctx } from './pages/shared';

vi.mock('./api', () => ({ api: vi.fn(), download: vi.fn(), upload: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const general = { id: 'general', label: 'general', kind: 'general' };
const group = { id: 'orion', label: 'orion', kind: 'group' };

it.each([[[general]], [[general, group]]])(
  'names the channel once: in the card, or in a rail when there is a choice (%#)',
  async (channels) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // jsdom lays nothing out, so it has no scrolling.
    Element.prototype.scrollTo = vi.fn();
    vi.mocked(api).mockImplementation(async (path) =>
      path === '/plugins/chat' ? { channels, max_file_mb: 25 } : [],
    );
    const host = document.createElement('div');
    const root = createRoot(host);
    const ctx = { tools: [{ id: 'chat', enabled: true }] } as unknown as Ctx;
    await act(async () => root.render(<ChatPage ctx={ctx} />));
    const rail = channels.length > 1;
    expect(!!host.querySelector('.chat-channels')).toBe(rail);
    expect(host.querySelector('h2')?.textContent).toBe(rail ? undefined : t('chat.general'));
    expect(host.textContent!.split(t('chat.general'))).toHaveLength(2);
    // The thread and the composer share the one card.
    expect(host.querySelector('.chat-panel .chat-messages')).not.toBeNull();
    expect(host.querySelector('.chat-panel .chat-compose')).not.toBeNull();
    await act(async () => root.unmount());
  },
);
