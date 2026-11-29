import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
}));

vi.mock('@/api', () => ({
  api: {
    collections: { list: vi.fn().mockResolvedValue([]) },
    links: { exploreGraph: mocks.exploreGraph },
    notes: { get: mocks.notesGet },
    concepts: { getNoteConcepts: mocks.getNoteConcepts },
  },
}));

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
});
