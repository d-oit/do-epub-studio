import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FootnotePopover } from './FootnotePopover';

const POPOVER = {
  kind: 'footnote' as const,
  title: null,
  attribution: null,
  html: '<p>Hello <a href="https://example.com/src">source</a> note</p>',
  text: 'Hello source note',
  top: 120,
  left: 40,
};

describe('FootnotePopover', () => {
  const mockOnClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom lacks the Popover API, so the component takes the JS fallback
    // path — the same path old browsers take in production.
    cleanup();
  });

  it('renders the sanitized footnote content with a dialog role', () => {
    render(
      <FootnotePopover
        popover={POPOVER}
        heading="Footnote"
        closeLabel="Close"
        onClose={mockOnClose}
      />,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'source' })).toBeInTheDocument();
    // sr-only live region announces the plain-text excerpt.
    expect(screen.getByText('Hello source note', { selector: '.sr-only' })).toBeInTheDocument();
    expect(screen.getByLabelText('Close')).toBeInTheDocument();
  });

  it('shows the glossary term title as the accessible name', () => {
    render(
      <FootnotePopover
        popover={{ ...POPOVER, kind: 'glossary', title: 'Warp threshold', attribution: 'Creator' }}
        heading="Glossary"
        closeLabel="Close"
        onClose={mockOnClose}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Warp threshold' })).toBeInTheDocument();
    expect(screen.getByText(/Creator/)).toBeInTheDocument();
  });

  it('closes via the close button', async () => {
    const user = userEvent.setup();
    render(
      <FootnotePopover
        popover={POPOVER}
        heading="Footnote"
        closeLabel="Close"
        onClose={mockOnClose}
      />,
    );
    await user.click(screen.getByLabelText('Close'));
    expect(mockOnClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape in the fallback path', () => {
    render(
      <FootnotePopover
        popover={POPOVER}
        heading="Footnote"
        closeLabel="Close"
        onClose={mockOnClose}
      />,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(mockOnClose).toHaveBeenCalledTimes(1);
  });

  it('closes on click outside in the fallback path', () => {
    render(
      <FootnotePopover
        popover={POPOVER}
        heading="Footnote"
        closeLabel="Close"
        onClose={mockOnClose}
      />,
    );
    fireEvent.mouseDown(document.body);
    expect(mockOnClose).toHaveBeenCalledTimes(1);
    mockOnClose.mockClear();
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(mockOnClose).not.toHaveBeenCalled();
  });

  it('intercepts link clicks inside the sanitized content', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      <FootnotePopover
        popover={POPOVER}
        heading="Footnote"
        closeLabel="Close"
        onClose={mockOnClose}
      />,
    );
    await user.click(screen.getByText('source'));
    expect(openSpy).toHaveBeenCalledWith(
      'https://example.com/src',
      '_blank',
      'noopener,noreferrer',
    );
    expect(mockOnClose).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('ignores internal fragment links instead of navigating', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      <FootnotePopover
        popover={{ ...POPOVER, html: '<p>See <a href="#other">other note</a></p>' }}
        heading="Footnote"
        closeLabel="Close"
        onClose={mockOnClose}
      />,
    );
    await user.click(screen.getByText('other note'));
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });
});
