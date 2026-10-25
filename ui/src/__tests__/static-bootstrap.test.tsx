import { act } from 'react';
import { screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Root } from 'react-dom/client';

// Any import of these modules is itself a failure: their module graph creates
// backend singletons before a component can choose the disconnected branch.
vi.mock('../lib/tauri', () => { throw new Error('static bootstrap imported desktop/backend module'); });
vi.mock('../api', () => { throw new Error('static bootstrap imported backend API module'); });

let mounted: Root | undefined;
vi.mock('react-dom/client', async (original) => {
  const actual = await original<typeof import('react-dom/client')>();
  return { ...actual, default: { ...actual, createRoot: (container: Element) => {
    mounted = actual.createRoot(container);
    return mounted;
  } } };
});

afterEach(async () => {
  if (mounted) await act(async () => mounted?.unmount());
  mounted = undefined;
  delete (window as Window & { __RUNTIME_CONFIG__?: unknown }).__RUNTIME_CONFIG__;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('boots the real disconnected application without backend modules or requests', async () => {
  (window as Window & { __RUNTIME_CONFIG__?: unknown }).__RUNTIME_CONFIG__ = { VITE_UI_MODE: 'static' };
  document.body.innerHTML = '<div id="root"></div>';
  const fetch = vi.fn(() => { throw new Error('static UI made a network request'); });
  vi.stubGlobal('fetch', fetch);
  await act(async () => { await import('../main'); });
  expect(screen.getByRole('heading', { name: /hall of the mind/i })).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Workspace offline');
  expect(fetch).not.toHaveBeenCalled();
});
