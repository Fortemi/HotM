import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { GraphExplorer } from '../GraphExplorerSigma';

vi.mock('sigma', () => {
  class SigmaMock {
    on() {}
    refresh() {}
    kill() {}
    getCamera() {
      return { getState: () => ({ x: 0, y: 0, ratio: 1, angle: 0 }), setState: () => {}, on: () => {} };
    }
  }
  return { default: SigmaMock };
});

const NODE_COUNT = 12;
const apiError = (statusCode: number) => Object.assign(new Error(`HTTP ${statusCode}`), { name: 'ApiError', statusCode });

const mocks = vi.hoisted(() => ({
  exploreGraph: vi.fn(),
  notesGet: vi.fn(),
  getNoteConcepts: vi.fn(),
  notesList: vi.fn(),
  getLinks: vi.fn(),
}));

vi.mock('@/api', () => ({
  api: {
    collections: { list: vi.fn().mockResolvedValue([]) },
    links: { exploreGraph: mocks.exploreGraph, getLinks: mocks.getLinks },
    notes: { get: mocks.notesGet, list: mocks.notesList },
    concepts: { getNoteConcepts: mocks.getNoteConcepts },
  },
}));

const abortReason = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/** A pending API call that, like the real transport, rejects when its signal aborts. */
function abortableHang<T>(signal: AbortSignal | undefined, onSettle?: () => void) {
  return new Promise<T>((_, reject) => {
    const abort = () => { onSettle?.(); reject(abortReason()); };
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
  });
}

const graphOf = (ids: string[], connected = true) => ({
  nodes: ids.map((id, i) => ({ id, title: id, depth: i === 0 ? 0 : 1 })),
  edges: connected && ids.length > 1 ? [{ from: ids[0], to: ids[1], score: 0.8 }] : [],
});

const loadingOverlay = (container: HTMLElement) => container.querySelector('.absolute.inset-0.z-10');

const enrichmentWarnings = (warn: { mock: { calls: unknown[][] } }) =>
  warn.mock.calls.filter(([m]) => typeof m === 'string' && m.startsWith('Graph enrichment'));

const noteDetail = {
  note: { collection_id: null, archived: false, created_at_utc: '2026-02-01T00:00:00Z', updated_at_utc: '2026-02-02T00:00:00Z' },
  tags: [],
};

describe('GraphExplorerSigma optional per-node enrichment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exploreGraph.mockResolvedValue({
      nodes: Array.from({ length: NODE_COUNT }, (_, i) => ({ id: `n${i}`, title: `Node ${i}`, depth: i === 0 ? 0 : 1 })),
      edges: [{ from: 'n0', to: 'n1', score: 0.8 }],
    });
    mocks.notesGet.mockResolvedValue(noteDetail);
    mocks.getNoteConcepts.mockResolvedValue([]);
    mocks.notesList.mockResolvedValue([]);
    mocks.getLinks.mockResolvedValue({ outgoing: [], incoming: [] });
  });

  it('renders the graph when every per-node concepts call returns 403', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.getNoteConcepts.mockRejectedValue(apiError(403));
    render(<GraphExplorer initialNoteId="n0" />);

    await waitFor(() => expect(mocks.getNoteConcepts).toHaveBeenCalledTimes(NODE_COUNT));
    await waitFor(() => expect(screen.getByText(/^nodes:/i)).toBeInTheDocument());
    expect(screen.queryByText(/HTTP 403/)).not.toBeInTheDocument();
    // One log per failure kind, not per node
    expect(enrichmentWarnings(warn)).toHaveLength(1);
    warn.mockRestore();
  });

  it('renders when concepts and note detail both fail with 404', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.getNoteConcepts.mockRejectedValue(apiError(404));
    mocks.notesGet.mockRejectedValue(apiError(404));
    render(<GraphExplorer initialNoteId="n0" />);
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(NODE_COUNT));
    await waitFor(() => expect(screen.getByText(/^nodes:/i)).toBeInTheDocument());
    expect(enrichmentWarnings(warn)).toHaveLength(2);
    warn.mockRestore();
  });

  it('bounds concurrent per-node enrichment fetches to 4', async () => {
    let inFlight = 0;
    let peak = 0;
    const slow = <T,>(value: T) => async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return value;
    };
    mocks.notesGet.mockImplementation(slow(noteDetail));
    mocks.getNoteConcepts.mockImplementation(slow([]));
    render(<GraphExplorer initialNoteId="n0" />);

    await waitFor(() => expect(mocks.getNoteConcepts).toHaveBeenCalledTimes(NODE_COUNT));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('surfaces 401 through the error path instead of swallowing it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getNoteConcepts.mockRejectedValue(apiError(401));
    render(<GraphExplorer initialNoteId="n0" />);
    await waitFor(() => expect(screen.getByText(/HTTP 401/)).toBeInTheDocument());
    error.mockRestore();
  });

  it('stops dispatching enrichment fetches after unmount', async () => {
    mocks.getNoteConcepts.mockImplementation(() => new Promise((r) => setTimeout(() => r([]), 20)));
    const { unmount } = render(<GraphExplorer initialNoteId="n0" />);
    await waitFor(() => expect(mocks.getNoteConcepts).toHaveBeenCalled());
    unmount();
    await new Promise((r) => setTimeout(r, 200));
    expect(mocks.getNoteConcepts.mock.calls.length).toBeLessThan(NODE_COUNT);
  });

  it('aborts the transport signal on unmount during a pending detail call and starts no concepts calls', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    mocks.notesGet.mockImplementation((_id: string, signal?: AbortSignal) => {
      signals.push(signal);
      return abortableHang(signal);
    });
    const { unmount } = render(<GraphExplorer initialNoteId="n0" />);
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(4));
    expect(signals.every((sig) => sig instanceof AbortSignal && !sig.aborted)).toBe(true);

    unmount();
    expect(signals.every((sig) => sig?.aborted)).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(mocks.getNoteConcepts).not.toHaveBeenCalled();
    expect(mocks.notesGet).toHaveBeenCalledTimes(4);
  });

  it('never has more than four enrichment requests outstanding across overlapping refreshes', async () => {
    let outstanding = 0;
    let peak = 0;
    mocks.notesGet.mockImplementation((_id: string, signal?: AbortSignal) => {
      outstanding++;
      peak = Math.max(peak, outstanding);
      return abortableHang(signal, () => { outstanding--; });
    });
    const { rerender } = render(<GraphExplorer initialNoteId="n0" />);
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(4));
    for (const [k, root] of [[8, 'n1'], [12, 'n2'], [16, 'n3']] as const) {
      rerender(<GraphExplorer initialNoteId={root} />);
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(k));
      expect(outstanding).toBeLessThanOrEqual(4);
    }
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('does not pivot the root for a load replaced by a newer root', async () => {
    mocks.notesList.mockResolvedValue([{ id: 'c1', title: 'c1' }]);
    mocks.getLinks.mockResolvedValue({ outgoing: [{}], incoming: [] });
    let releasePivot!: () => void;
    const pivotGraph = new Promise<void>((r) => { releasePivot = r; });
    mocks.exploreGraph.mockImplementation(async (id: string) => {
      if (id === 'iso') return graphOf(['iso'], false);
      if (id === 'c1') { await pivotGraph; return graphOf(['c1', 'x']); }
      return graphOf([id, 'x']);
    });
    const { rerender } = render(<GraphExplorer initialNoteId="iso" />);
    await waitFor(() => expect(mocks.exploreGraph).toHaveBeenCalledWith('c1', expect.anything()));
    rerender(<GraphExplorer initialNoteId="newer" />);
    await waitFor(() => expect(mocks.exploreGraph).toHaveBeenCalledWith('newer', expect.anything()));
    await act(async () => { releasePivot(); await new Promise((r) => setTimeout(r, 50)); });

    const roots = mocks.exploreGraph.mock.calls.map(([id]) => id);
    expect(roots.filter((id) => id === 'c1')).toHaveLength(1);
    expect(roots[roots.length - 1]).toBe('newer');
  });

  it('starts no further requests when unmounted during the isolated-root pivot', async () => {
    let releaseCandidates!: () => void;
    const candidates = new Promise<void>((r) => { releaseCandidates = r; });
    mocks.exploreGraph.mockImplementation(async (id: string) => graphOf([id], false));
    mocks.notesList.mockImplementation(async () => { await candidates; return [{ id: 'c1', title: 'c1' }]; });
    mocks.getLinks.mockResolvedValue({ outgoing: [{}], incoming: [] });
    const { unmount } = render(<GraphExplorer initialNoteId="iso" />);
    await waitFor(() => expect(mocks.notesList).toHaveBeenCalledTimes(1));
    unmount();
    releaseCandidates();
    await new Promise((r) => setTimeout(r, 50));
    expect(mocks.getLinks).not.toHaveBeenCalled();
    expect(mocks.exploreGraph).toHaveBeenCalledTimes(1);
    expect(mocks.notesList).toHaveBeenCalledTimes(1);
  });

  it('shows a 401 promptly and aborts an unresolved sibling', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let hungSignal: AbortSignal | undefined;
    mocks.notesGet.mockImplementation((id: string, signal?: AbortSignal) => {
      if (id === 'n0') { hungSignal = signal; return abortableHang(signal); }
      return Promise.resolve(noteDetail);
    });
    mocks.getNoteConcepts.mockImplementation((id: string) =>
      id === 'n1' ? Promise.reject(apiError(401)) : Promise.resolve([]));
    render(<GraphExplorer initialNoteId="n0" />);
    await waitFor(() => expect(screen.getByText(/HTTP 401/)).toBeInTheDocument());
    expect(hungSignal?.aborted).toBe(true);
    error.mockRestore();
  });

  it('clears loading when the root is cleared during a load', async () => {
    mocks.notesGet.mockImplementation((_id: string, signal?: AbortSignal) => abortableHang(signal));
    const { container, rerender } = render(<GraphExplorer initialNoteId="n0" />);
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalled());
    expect(loadingOverlay(container)).not.toBeNull();
    rerender(<GraphExplorer initialNoteId={undefined} />);
    await waitFor(() => expect(loadingOverlay(container)).toBeNull());
  });
});
