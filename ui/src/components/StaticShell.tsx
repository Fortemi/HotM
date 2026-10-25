import { useState } from 'react';
import './StaticShell.css';

type StaticView = 'notes' | 'graph' | 'search';

/** Public shell only: no API, auth, websocket, tenant, or customer data access. */
export function StaticShell() {
  const [view, setView] = useState<StaticView>('notes');
  const [showDetails, setShowDetails] = useState(false);
  const viewCopy: Record<StaticView, { title: string; body: string }> = {
    notes: { title: 'Notes', body: 'Your notes will appear here after secure sign-in is available.' },
    graph: { title: 'Knowledge graph', body: 'The graph is empty until an authenticated workspace is connected.' },
    search: { title: 'Search', body: 'Search becomes available when the connected workspace is ready.' },
  };
  const active = viewCopy[view];
  return (
    <main className="static-shell" aria-labelledby="static-shell-title">
      <div className="static-shell__app">
        <header className="static-shell__header">
          <div><p className="static-shell__eyebrow">Fortemi</p><h1 id="static-shell-title">Hall of the Mind</h1></div>
          <span className="static-shell__connection" role="status">Workspace offline</span>
        </header>
        <div className="static-shell__body">
          <nav aria-label="Workspace views" className="static-shell__nav">
            {(Object.keys(viewCopy) as StaticView[]).map((item) => (
              <button key={item} type="button" className={item === view ? 'is-active' : ''} onClick={() => setView(item)}>
                {viewCopy[item].title}
              </button>
            ))}
          </nav>
          <section className="static-shell__content" aria-live="polite">
            <p className="static-shell__eyebrow">{active.title}</p>
            <h2>{active.title}</h2>
            <p className="static-shell__status">{active.body}</p>
            <p className="static-shell__notice">No workspace data is displayed. Sign-in and workspace actions are disabled until the secure service is available.</p>
            <button type="button" onClick={() => setShowDetails((visible) => !visible)}>
              {showDetails ? 'Hide connection details' : 'Show connection details'}
            </button>
            {showDetails && <p className="static-shell__details" role="note">Please try again when the workspace is available.</p>}
          </section>
        </div>
      </div>
    </main>
  );
}
