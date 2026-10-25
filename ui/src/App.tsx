import { lazy, Suspense } from 'react';
import { isStaticUiMode } from './lib/runtime-config';
import { StaticShell } from './components/StaticShell';

// Keep backend singletons out of the public, disconnected UI module graph.
const FullApp = lazy(() => import('./FullApp'));

export default function App() {
  return isStaticUiMode() ? <StaticShell /> : (
    <Suspense fallback={<p role="status">Opening workspace…</p>}>
      <FullApp />
    </Suspense>
  );
}
