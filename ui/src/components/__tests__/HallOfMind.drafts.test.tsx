import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HallOfMind } from '../HallOfMind';
import { api, type NoteFull, type NoteSummary } from '@/services/api';
import * as dataContext from '@/api/data-context';
import { setActiveMemory } from '@/api/memory-context';
import { realtimeEventBus } from '@/services/realtimeEventBus';

vi.mock('@/services/api');
vi.mock('@/services/websocket', () => ({
  useWebSocket: vi.fn(() => ({ connected: false, queueStatus: { total_jobs: 0, running: 0, pending: 0 } })),
  default: {
    subscribe: vi.fn(() => vi.fn()),
    subscribeConnection: vi.fn(() => vi.fn()),
    subscribeConnectionState: vi.fn(() => vi.fn()),
    getConnectionStatus: vi.fn(() => false),
    getConnectionState: vi.fn(() => 'disconnected'),
    connect: vi.fn(), disconnect: vi.fn(), send: vi.fn(),
  },
}));
const snapshot = vi.hoisted(() => ({
  activeJobs: new Map(), completedJobs: [],
  queueStatus: { total_jobs: 0, running: 0, pending: 0 },
  activeStepLabel: null, pauseState: { global: 'running', archives: {} },
  connected: false, connectionState: 'disconnected', isQueueStalled: false,
  queueStatusAgeMs: 0, lastUpdatedAt: 0,
}));
vi.mock('@/services/jobEventStore', () => ({
  jobEventStore: {
    subscribe: vi.fn(() => vi.fn()), getSnapshot: () => snapshot,
    getServerSnapshot: () => snapshot, refreshPauseState: vi.fn(),
  },
}));
// Exercise the shell's controlled editor state without CodeMirror's DOM layout needs.
vi.mock('../MarkdownEditor', () => ({
  MarkdownEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Note content" value={value} onChange={event => onChange(event.target.value)} />
  ),
}));

const makeNote = (id: string): NoteFull => ({
  note: {
    id, title: `Note ${id}`, format: 'markdown', source: 'user',
    created_at_utc: '2026-11-06T12:00:00Z', updated_at_utc: '2026-11-06T12:00:00Z',
    starred: false, archived: false,
  },
  original: { content: `Original ${id}`, hash: id },
  revised: { content: `Revised ${id}`, model: 'test' },
  tags: [], links: [],
});
const summaries: NoteSummary[] = ['A', 'B'].map(id => ({
  id, title: `Note ${id}`, snippet: `Original ${id}`,
  created_at_utc: '2026-11-06T12:00:00Z', updated_at_utc: '2026-11-06T12:00:00Z',
  starred: false, archived: false, tags: [], has_revision: true, metadata: {},
}));
const mockApi = vi.mocked(api);

async function selectNote(id: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Note ${id}` }));
  await waitFor(() => expect(mockApi.getNote).toHaveBeenCalledWith(id));
}
async function editNote() {
  await selectNote('A');
  await userEvent.click(screen.getByRole('tab', { name: 'Edit' }));
  await screen.findByDisplayValue('Original A');
  fireEvent.change(screen.getByRole('textbox', { name: 'Note content' }), { target: { value: 'Unsaved A' } });
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
}
async function expectDraftRestored() {
  await selectNote('B');
  await screen.findByDisplayValue('Original B');
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  await selectNote('A');
  expect(await screen.findByDisplayValue('Unsaved A')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('hotm.notesNavigatorExpanded.mobile', 'true');
  mockApi.checkHealth.mockResolvedValue({ ok: true, db: true, vector: true, ollama: true });
  mockApi.getNotes.mockResolvedValue(summaries);
  mockApi.getRecentNotes.mockResolvedValue([]);
  mockApi.getAllLabels.mockResolvedValue([]);
  mockApi.getNote.mockImplementation(async id => makeNote(id));
  mockApi.updateOriginalContent.mockResolvedValue(undefined);
  mockApi.updateRevision.mockResolvedValue(undefined);
  vi.spyOn(window, 'alert').mockImplementation(() => {});
});

// Full-shell interaction tests; shared CI runners need more than the 5s default.
describe('HallOfMind unsaved drafts', { timeout: 20_000 }, () => {
  it.each(['memory', 'endpoint'] as const)('removes obsolete draft entries on a %s context change', async (context) => {
    render(<HallOfMind />);
    await editNote();
    const oldKey = `${dataContext.getDataContextRevision()}:A`;
    // Observe eviction itself: UI isolation alone cannot detect orphaned map entries.
    const evictions = vi.spyOn(Map.prototype, 'delete');
    act(() => {
      if (context === 'memory') setActiveMemory('other-memory');
      else dataContext.setDataApiEndpoint('http://context-change.test/api/v1');
    });
    expect(evictions).toHaveBeenCalledWith(oldKey);
    await selectNote('B');
    await selectNote('A');
    expect(await screen.findByDisplayValue('Original A')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    if (context === 'memory') {
      act(() => setActiveMemory(null));
      await selectNote('A');
      expect(await screen.findByDisplayValue('Original A')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    }
  });

  it('retains drafts on a memory signal with no context revision change', async () => {
    render(<HallOfMind />);
    await editNote();
    act(() => setActiveMemory(null));
    await selectNote('A');
    expect(await screen.findByDisplayValue('Unsaved A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it.each(['local', 'realtime'] as const)('removes a note draft regardless of its revision on %s delete', async (source) => {
    render(<HallOfMind />);
    await editNote();
    const revision = dataContext.getDataContextRevision();
    const evictions = vi.spyOn(Map.prototype, 'delete');
    // Simulate an entry from an earlier revision without emitting a pruning signal.
    vi.spyOn(dataContext, 'getDataContextRevision').mockReturnValue(revision + 1);
    if (source === 'local') {
      mockApi.deleteNote.mockResolvedValueOnce(undefined);
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Note A' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: /Delete Note/ }));
      await userEvent.click(await screen.findByRole('button', { name: 'Delete Note' }));
      await waitFor(() => expect(mockApi.deleteNote).toHaveBeenCalledWith('A'));
    } else {
      act(() => realtimeEventBus.publish({ type: 'NoteDeleted', note_id: 'A' }));
    }
    expect(evictions).toHaveBeenCalledWith(`${revision}:A`);
  });

  it('restores edited text and unsaved state after switching notes', async () => {
    render(<HallOfMind />);
    await editNote();
    await expectDraftRestored();
  });

  it('keeps edited text and unsaved state after a failed save and navigation', async () => {
    mockApi.updateOriginalContent.mockRejectedValueOnce(new Error('Save failed'));
    render(<HallOfMind />);
    await editNote();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('Failed to save note')));
    expect(mockApi.updateOriginalContent).toHaveBeenCalledWith('A', 'Unsaved A');
    await expectDraftRestored();
  });

  it('restores AI-version edits and editing mode as well as original edits', async () => {
    render(<HallOfMind />);
    await editNote();
    await userEvent.click(screen.getByRole('button', { name: 'Edit AI Version' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note content' }), { target: { value: 'Unsaved AI A' } });
    await selectNote('B');
    await selectNote('A');
    expect(await screen.findByDisplayValue('Unsaved AI A')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Original' }));
    expect(screen.getByDisplayValue('Unsaved A')).toBeInTheDocument();
  });

  it('keeps the other version dirty when only one version is saved', async () => {
    render(<HallOfMind />);
    await editNote();
    await userEvent.click(screen.getByRole('button', { name: 'Edit AI Version' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note content' }), { target: { value: 'Unsaved AI A' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockApi.updateRevision).toHaveBeenCalledWith('A', 'Unsaved AI A', expect.any(String)));
    await userEvent.click(screen.getByRole('button', { name: 'Edit Original' }));
    await expectDraftRestored();
  });

  it('does not overwrite a draft when a selection fetch resolves late', async () => {
    let resolveNote!: (note: NoteFull) => void;
    mockApi.getNote.mockImplementationOnce(() => new Promise(resolve => { resolveNote = resolve; }));
    render(<HallOfMind />);
    await editNote();
    await act(async () => resolveNote(makeNote('A')));
    expect(screen.getByDisplayValue('Unsaved A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('does not switch back when an earlier selection fetch resolves late', async () => {
    let resolveNote!: (note: NoteFull) => void;
    mockApi.getNote.mockImplementationOnce(() => new Promise(resolve => { resolveNote = resolve; }));
    render(<HallOfMind />);
    await editNote();
    await selectNote('B');
    await screen.findByDisplayValue('Original B');
    await act(async () => resolveNote(makeNote('A')));
    expect(screen.getByDisplayValue('Original B')).toBeInTheDocument();
    await selectNote('A');
    expect(await screen.findByDisplayValue('Unsaved A')).toBeInTheDocument();
  });

  it('keeps the draft when a new note replaces the open note', async () => {
    mockApi.createNote.mockResolvedValueOnce({ note_id: 'C' });
    render(<HallOfMind />);
    await editNote();
    await userEvent.click(screen.getByRole('button', { name: 'Quick Note' }));
    fireEvent.change(screen.getByPlaceholderText('Quick note... (Ctrl+Enter to save)'), { target: { value: 'Original C' } });
    await userEvent.click(screen.getByRole('button', { name: 'Create Note' }));
    await screen.findByDisplayValue('Original C');
    await selectNote('A');
    expect(await screen.findByDisplayValue('Unsaved A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('keeps a draft when search result selection replaces the open note', async () => {
    mockApi.searchNotes.mockResolvedValueOnce([{ note_id: 'B', score: 1, snippet: 'Original B' }]);
    render(<HallOfMind />);
    await editNote();
    fireEvent.change(screen.getByPlaceholderText('Search your mind...'), { target: { value: 'Original B' } });
    await userEvent.click(await screen.findByRole('button', { name: /Original B/i }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Note content' })).toHaveValue('Original B'));
    await selectNote('A');
    expect(await screen.findByDisplayValue('Unsaved A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('restores a draft through browser history navigation', async () => {
    render(<HallOfMind />);
    await editNote();
    await selectNote('B');
    await screen.findByDisplayValue('Original B');
    act(() => window.dispatchEvent(new PopStateEvent('popstate', { state: { noteId: 'A', tab: 'edit' } })));
    expect(screen.getByDisplayValue('Unsaved A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('keeps the current draft when deletion of a previously selected note completes', async () => {
    let resolveDelete!: () => void;
    mockApi.deleteNote.mockImplementationOnce(() => new Promise<void>(resolve => { resolveDelete = resolve; }));
    render(<HallOfMind />);
    await editNote();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Note A' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Delete Note/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Note' }));
    await waitFor(() => expect(mockApi.deleteNote).toHaveBeenCalledWith('A'));
    await selectNote('B');
    fireEvent.change(screen.getByRole('textbox', { name: 'Note content' }), { target: { value: 'Unsaved B' } });
    await act(async () => resolveDelete());
    expect(screen.getByDisplayValue('Unsaved B')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('keeps newer edits dirty when an earlier save completes', async () => {
    let resolveSave!: () => void;
    mockApi.updateOriginalContent.mockImplementationOnce(() => new Promise<void>(resolve => { resolveSave = resolve; }));
    render(<HallOfMind />);
    await editNote();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockApi.updateOriginalContent).toHaveBeenCalledWith('A', 'Unsaved A'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note content' }), { target: { value: 'Newer A' } });
    await act(async () => resolveSave());
    expect(screen.getByDisplayValue('Newer A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    await selectNote('B');
    await selectNote('A');
    expect(await screen.findByDisplayValue('Newer A')).toBeInTheDocument();
  });

  it('clears the saved draft after a successful save', async () => {
    render(<HallOfMind />);
    await editNote();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockApi.updateOriginalContent).toHaveBeenCalledWith('A', 'Unsaved A'));
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    mockApi.getNote.mockImplementation(async id => {
      const note = makeNote(id);
      if (id === 'A') note.original.content = 'Unsaved A';
      return note;
    });
    await selectNote('B');
    await selectNote('A');
    expect(await screen.findByDisplayValue('Unsaved A')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

});
