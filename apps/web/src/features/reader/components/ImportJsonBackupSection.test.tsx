import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ANNOTATION_INTERCHANGE_MAX_BYTES } from '@do-epub-studio/schema';
import { ImportJsonBackupSection } from './ImportJsonBackupSection';
import { buildAnnotationInterchange } from '../lib/annotation-interchange';
import { useAuthStore } from '../../../stores/auth';
import { useReaderStore } from '../../../stores/reader';

const { mockFetchInterchange, mockSaveInterchange, stableT } = vi.hoisted(() => ({
  mockFetchInterchange: vi.fn(),
  mockSaveInterchange: vi.fn(),
  // One stable t for the whole file: a fresh function per render would
  // retrigger effect/callback dependency arrays on every render.
  stableT: (key: string) => key,
}));

vi.mock('../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: stableT, locale: 'en' }),
}));

// Only the network boundary is mocked: the real hook, real interchange lib,
// and real stores run, so the invalid_format error code is genuinely exercised.
vi.mock('../../../lib/api/annotation-interchange', () => ({
  fetchAnnotationInterchange: mockFetchInterchange,
  saveAnnotationInterchange: mockSaveInterchange,
}));

function renderSection(onImported = vi.fn()) {
  const utils = render(<ImportJsonBackupSection onImported={onImported} />);
  const input = utils.container.querySelector<HTMLInputElement>('#reader-import-json-file');
  if (!input) throw new Error('JSON backup file input not found');
  return { onImported, input };
}

function validBackupFile(): File {
  const document = buildAnnotationInterchange({
    bookId: 'book-1',
    bookTitle: 'My Book',
    state: {
      highlights: [
        {
          id: 'h1',
          chapterRef: 'ch-1',
          cfiRange: 'epubcfi(/6/4)',
          selectedText: 'quoted text',
          note: 'a note',
          color: '#ffeb3b',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      comments: [],
      bookmarks: [],
    },
  });
  return new File([JSON.stringify(document)], 'backup.json', { type: 'application/json' });
}

async function pickFile(input: HTMLInputElement, file: File): Promise<void> {
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchInterchange.mockResolvedValue(null);
  mockSaveInterchange.mockResolvedValue(undefined);
  act(() => {
    useAuthStore.setState({ bookId: 'book-1', bookTitle: 'My Book', sessionToken: 'reader-token' });
    useReaderStore.setState({
      isOffline: false,
      highlights: [],
      comments: [],
      bookmarks: [],
      annotationInterchangeDocument: null,
      annotationInterchangeBookId: null,
    });
  });
});

afterEach(() => {
  act(() => {
    useAuthStore.setState({ bookId: null, bookTitle: null, sessionToken: null });
    useReaderStore.setState({
      isOffline: false,
      highlights: [],
      comments: [],
      bookmarks: [],
      annotationInterchangeDocument: null,
      annotationInterchangeBookId: null,
    });
  });
});

describe('ImportJsonBackupSection', () => {
  it('renders the JSON backup controls enabled with a session while online', () => {
    renderSection();
    expect(screen.getByText('reader.import.jsonDescription')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'reader.import.jsonChooseFile' })).toBeEnabled();
  });

  it('disables the picker and explains when there is no session', () => {
    act(() => {
      useAuthStore.setState({ sessionToken: null });
    });
    renderSection();
    expect(screen.getByRole('button', { name: 'reader.import.jsonChooseFile' })).toBeDisabled();
    expect(screen.getByText('reader.import.sessionRequired')).toBeInTheDocument();
  });

  it('disables the picker and explains when offline', () => {
    act(() => {
      useReaderStore.setState({ isOffline: true });
    });
    renderSection();
    expect(screen.getByRole('button', { name: 'reader.import.jsonChooseFile' })).toBeDisabled();
    expect(screen.getByText('reader.import.jsonOnlineRequired')).toBeInTheDocument();
  });

  it('rejects an oversized file before reading it', async () => {
    const { input } = renderSection();
    const big = new File([new Uint8Array(ANNOTATION_INTERCHANGE_MAX_BYTES + 1)], 'big.json', {
      type: 'application/json',
    });
    await pickFile(input, big);
    expect(await screen.findByRole('alert')).toHaveTextContent('reader.import.tooLarge');
    expect(mockSaveInterchange).not.toHaveBeenCalled();
  });

  it('maps a parse failure to the invalid-format message and stays open', async () => {
    const { input, onImported } = renderSection();
    const broken = new File(['this is not json {'], 'broken.json', { type: 'application/json' });
    await pickFile(input, broken);
    expect(await screen.findByRole('alert')).toHaveTextContent('reader.import.jsonInvalidFormat');
    expect(onImported).not.toHaveBeenCalled();
    expect(mockSaveInterchange).not.toHaveBeenCalled();
    // The input is reset so picking the same file again re-triggers onChange.
    expect(input.value).toBe('');
  });

  it('imports a valid backup, merges it into the reader store, and closes', async () => {
    const { input, onImported } = renderSection();
    await pickFile(input, validBackupFile());
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    expect(mockSaveInterchange).toHaveBeenCalledWith(
      'book-1',
      expect.objectContaining({ source: 'urn:do-epub-studio:publication:book-1' }),
      'reader-token',
    );
    expect(useReaderStore.getState().highlights.some((h) => h.id === 'h1')).toBe(true);
  });

  it('publishes the merged document to the shared store cell that export reads (GOAP-318)', async () => {
    const { input, onImported } = renderSection();
    await pickFile(input, validBackupFile());
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    const state = useReaderStore.getState();
    expect(state.annotationInterchangeBookId).toBe('book-1');
    expect(state.annotationInterchangeDocument).toMatchObject({
      source: 'urn:do-epub-studio:publication:book-1',
    });
  });

  it('shows the generic message when persisting the merge fails', async () => {
    mockSaveInterchange.mockRejectedValue(new Error('network down'));
    const { input, onImported } = renderSection();
    await pickFile(input, validBackupFile());
    expect(await screen.findByRole('alert')).toHaveTextContent('reader.import.jsonError');
    expect(onImported).not.toHaveBeenCalled();
  });
});
