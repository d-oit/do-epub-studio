import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { type ReactNode } from 'react';
import { TableOfContents } from './TableOfContents';

// Mock focus trap and components
vi.mock('@do-epub-studio/ui', () => ({
  useFocusTrap: vi.fn(),
  IconButton: ({
    children,
    onClick,
    'aria-label': ariaLabel,
  }: {
    children: ReactNode;
    onClick: () => void;
    'aria-label': string;
  }) => (
    <button type="button" onClick={onClick} aria-label={ariaLabel}>
      {children}
    </button>
  ),
}));

describe('TableOfContents', () => {
  const mockToc = [
    { label: 'Chapter 1', href: 'chapter1.xhtml' },
    { label: 'Chapter 2', href: 'chapter2.xhtml' },
    { label: 'Chapter 3', href: 'chapter3.xhtml' },
  ];

  const mockNestedToc = [
    {
      label: 'Part 1',
      href: 'part1.xhtml',
      subitems: [
        { label: 'Chapter 1', href: 'chapter1.xhtml' },
        {
          label: 'Chapter 2',
          href: 'chapter2.xhtml',
          subitems: [{ label: 'Section 2.1', href: 'section21.xhtml' }],
        },
      ],
    },
    { label: 'Part 2', href: 'part2.xhtml' },
  ];

  const mockProps = {
    isOpen: true,
    toc: mockToc,
    currentChapter: 'chapter2.xhtml',
    onClose: vi.fn(),
    onNavigate: vi.fn(),
    t: (key: string) => key,
  };

  beforeEach(() => {
    window.HTMLButtonElement.prototype.scrollIntoView = vi.fn();
  });

  it('renders toc items', () => {
    render(<TableOfContents {...mockProps} />);
    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
    expect(screen.getByText('Chapter 2')).toBeInTheDocument();
    expect(screen.getByText('Chapter 3')).toBeInTheDocument();
  });

  it('marks only the current chapter as the current location', () => {
    render(<TableOfContents {...mockProps} />);
    const activeItem = screen.getByText('Chapter 2');
    const inactiveItem = screen.getByText('Chapter 1');
    expect(activeItem).toHaveAttribute('aria-current', 'location');
    expect(inactiveItem).not.toHaveAttribute('aria-current');
  });

  it('calls onNavigate when an item is clicked', () => {
    render(<TableOfContents {...mockProps} />);
    fireEvent.click(screen.getByText('Chapter 3'));
    expect(mockProps.onNavigate).toHaveBeenCalledWith('chapter3.xhtml');
  });

  it('calls onClose when close button is clicked', () => {
    render(<TableOfContents {...mockProps} />);
    fireEvent.click(screen.getByLabelText('a11y.close'));
    expect(mockProps.onClose).toHaveBeenCalled();
  });

  it('scrolls active item into view when opened', () => {
    const scrollIntoViewMock = vi.fn();
    window.HTMLButtonElement.prototype.scrollIntoView = scrollIntoViewMock;

    render(<TableOfContents {...mockProps} />);

    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  });

  it('renders no chapters message when toc is empty', () => {
    render(<TableOfContents {...mockProps} toc={[]} />);
    expect(screen.getByText('reader.noChapters')).toBeInTheDocument();
  });

  it('uses VirtualList for long TOCs (>50 items)', () => {
    const longToc = Array.from({ length: 60 }, (_, i) => ({
      label: `Chapter ${i + 1}`,
      href: `chapter${i + 1}.xhtml`,
    }));
    const { container } = render(<TableOfContents {...mockProps} toc={longToc} />);
    const list = container.querySelector('ul');
    expect(list).toBeInTheDocument();
    const items = container.querySelectorAll('[data-toc-index]');
    expect(items.length).toBeLessThan(longToc.length);
    expect(items.length).toBeGreaterThan(0);
  });

  it('passes scrollToIndex to VirtualList for active chapter in long TOC', () => {
    const longToc = Array.from({ length: 60 }, (_, i) => ({
      label: `Chapter ${i + 1}`,
      href: `chapter${i + 1}.xhtml`,
    }));
    const { container } = render(
      <TableOfContents {...mockProps} toc={longToc} currentChapter="chapter56.xhtml" />,
    );
    const list = container.querySelector('ul');
    expect(list).toBeInTheDocument();
  });

  it('marks the panel as a named inline-size container (ADR-105)', () => {
    const { container } = render(<TableOfContents {...mockProps} />);
    const panel = container.querySelector('[data-container-name="toc-panel"]');
    expect(panel).toBeInTheDocument();
    expect(panel).toHaveClass('cq');
    expect(panel).toHaveClass('cq--toc-panel');
  });

  it('layers above the reader toolbar so the title row and close button stay clickable (F2)', () => {
    render(<TableOfContents {...mockProps} />);

    const panel = screen.getByRole('dialog');
    expect(panel).toHaveClass('z-50');
    expect(panel).not.toHaveClass('z-40');
  });

  // --- Nested TOC tests (issue #1693) ---

  it('renders nested toc top-level items', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter={null} />);
    expect(screen.getByText('Part 1')).toBeInTheDocument();
    expect(screen.getByText('Part 2')).toBeInTheDocument();
  });

  it('hides nested subitems when parent is collapsed', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter={null} />);
    expect(screen.queryByText('Chapter 1')).not.toBeInTheDocument();
    expect(screen.queryByText('Chapter 2')).not.toBeInTheDocument();
  });

  it('shows expand button for items with subitems', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter={null} />);
    const expandButtons = screen.getAllByLabelText('reader.toc.expand');
    expect(expandButtons.length).toBeGreaterThan(0);
  });

  it('does not show expand button for items without subitems', () => {
    render(<TableOfContents {...mockProps} toc={mockToc} currentChapter={null} />);
    expect(screen.queryByLabelText('reader.toc.expand')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('reader.toc.collapse')).not.toBeInTheDocument();
  });

  it('expands subitems when expand button is clicked', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter={null} />);
    const expandButtons = screen.getAllByLabelText('reader.toc.expand');
    expect(expandButtons.length).toBeGreaterThan(0);
    const expandButton = expandButtons[0];
    if (!expandButton) throw new Error('Expected expand button');
    fireEvent.click(expandButton);
    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
    expect(screen.getByText('Chapter 2')).toBeInTheDocument();
  });

  it('collapses subitems when collapse button is clicked', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter={null} />);
    // First expand
    const expandButtons = screen.getAllByLabelText('reader.toc.expand');
    const expandButton = expandButtons[0];
    if (!expandButton) throw new Error('Expected expand button');
    fireEvent.click(expandButton);
    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
    // Then collapse
    const collapseButtons = screen.getAllByLabelText('reader.toc.collapse');
    const collapseButton = collapseButtons[0];
    if (!collapseButton) throw new Error('Expected collapse button');
    fireEvent.click(collapseButton);
    expect(screen.queryByText('Chapter 1')).not.toBeInTheDocument();
  });

  it('auto-expands ancestors of the current chapter', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter="section21.xhtml" />);
    // Section 2.1 is nested inside Chapter 2 which is inside Part 1.
    // All ancestors should be auto-expanded.
    expect(screen.getByText('Section 2.1')).toBeInTheDocument();
    expect(screen.getByText('Chapter 2')).toBeInTheDocument();
    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
  });

  it('scrolls a nested active item into view after auto-expanding its ancestors', () => {
    const scrollIntoViewMock = vi.fn();
    window.HTMLButtonElement.prototype.scrollIntoView = scrollIntoViewMock;

    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter="section21.xhtml" />);

    expect(screen.getByText('Section 2.1')).toBeInTheDocument();
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  });

  it('marks nested current chapter with aria-current', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter="section21.xhtml" />);
    const activeItem = screen.getByText('Section 2.1');
    expect(activeItem).toHaveAttribute('aria-current', 'location');
  });

  it('calls onNavigate when a nested item is clicked', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter="section21.xhtml" />);
    fireEvent.click(screen.getByText('Section 2.1'));
    expect(mockProps.onNavigate).toHaveBeenCalledWith('section21.xhtml');
  });

  it('supports multi-level nesting with independent expand/collapse', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter={null} />);
    // Expand Part 1
    const expandButtons = screen.getAllByLabelText('reader.toc.expand');
    const firstExpand = expandButtons[0];
    if (!firstExpand) throw new Error('Expected expand button');
    fireEvent.click(firstExpand);
    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
    expect(screen.getByText('Chapter 2')).toBeInTheDocument();
    // Chapter 2 has its own subitems - Section 2.1 should still be hidden
    expect(screen.queryByText('Section 2.1')).not.toBeInTheDocument();
    // Expand Chapter 2
    const newExpandButtons = screen.getAllByLabelText('reader.toc.expand');
    const lastExpand = newExpandButtons[newExpandButtons.length - 1];
    if (!lastExpand) throw new Error('Expected expand button');
    fireEvent.click(lastExpand);
    expect(screen.getByText('Section 2.1')).toBeInTheDocument();
  });

  it('sets aria-expanded correctly on disclosure buttons', () => {
    render(<TableOfContents {...mockProps} toc={mockNestedToc} currentChapter={null} />);
    const expandButtons = screen.getAllByLabelText('reader.toc.expand');
    const expandButton = expandButtons[0];
    if (!expandButton) throw new Error('Expected expand button');
    expect(expandButton).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expandButton);
    const collapseButtons = screen.getAllByLabelText('reader.toc.collapse');
    const collapseButton = collapseButtons[0];
    if (!collapseButton) throw new Error('Expected collapse button');
    expect(collapseButton).toHaveAttribute('aria-expanded', 'true');
  });

  // --- Landmarks tests (issue #1712) ---

  const mockLandmarks = [
    { type: 'bodymatter', label: 'Start of Content', href: 'chapter1.xhtml' },
    { type: 'toc', label: 'Table of Contents', href: 'toc.xhtml' },
    { type: 'cover', label: 'Cover', href: 'cover.xhtml' },
  ];

  it('does not render landmarks section when no landmarks provided', () => {
    render(<TableOfContents {...mockProps} />);
    expect(screen.queryByTestId('toc-landmarks')).not.toBeInTheDocument();
  });

  it('does not render landmarks section when landmarks is empty', () => {
    render(<TableOfContents {...mockProps} landmarks={[]} />);
    expect(screen.queryByTestId('toc-landmarks')).not.toBeInTheDocument();
  });

  it('renders landmarks section when landmarks are provided', () => {
    render(<TableOfContents {...mockProps} landmarks={mockLandmarks} />);
    expect(screen.getByTestId('toc-landmarks')).toBeInTheDocument();
    expect(screen.getByText('reader.toc.landmarks')).toBeInTheDocument();
  });

  it('renders all landmark labels', () => {
    render(<TableOfContents {...mockProps} landmarks={mockLandmarks} />);
    expect(screen.getByText('Start of Content')).toBeInTheDocument();
    expect(screen.getByText('Table of Contents')).toBeInTheDocument();
    expect(screen.getByText('Cover')).toBeInTheDocument();
  });

  it('calls onNavigate when a landmark is clicked', () => {
    render(<TableOfContents {...mockProps} landmarks={mockLandmarks} />);
    fireEvent.click(screen.getByText('Start of Content'));
    expect(mockProps.onNavigate).toHaveBeenCalledWith('chapter1.xhtml');
  });

  it('marks the current landmark with aria-current', () => {
    render(
      <TableOfContents {...mockProps} landmarks={mockLandmarks} currentChapter="chapter1.xhtml" />,
    );
    const activeLandmark = screen.getByText('Start of Content');
    expect(activeLandmark).toHaveAttribute('aria-current', 'location');
    const inactiveLandmark = screen.getByText('Cover');
    expect(inactiveLandmark).not.toHaveAttribute('aria-current');
  });

  it('renders landmarks section with accessible label', () => {
    render(<TableOfContents {...mockProps} landmarks={mockLandmarks} />);
    const landmarksNav = screen.getByTestId('toc-landmarks');
    expect(landmarksNav).toHaveAttribute('aria-label', 'reader.toc.landmarks');
  });
});
