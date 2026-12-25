import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ReaderSettingsPanel } from './ReaderSettingsPanel';

describe('ReaderSettingsPanel', () => {
  const mockProps = {
    isOpen: true,
    onClose: vi.fn(),
    theme: 'light' as const,
    fontSize: 'medium' as const,
    fontFamily: 'serif' as const,
    lineHeight: 2,
    pageWidth: 'normal' as const,
    onSetTheme: vi.fn(),
    onSetFontSize: vi.fn(),
    onSetFontFamily: vi.fn(),
    onSetLineHeight: vi.fn(),
    onSetPageWidth: vi.fn(),
    t: (key: string) => key,
    aiEnabled: false,
    onSetAiEnabled: vi.fn(),
  };

  it('handles Escape key', () => {
    render(<ReaderSettingsPanel {...mockProps} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mockProps.onClose).toHaveBeenCalled();
  });

  it('renders with correct aria-labels and aria-pressed states', () => {
    render(<ReaderSettingsPanel {...mockProps} />);

    const lightButton = screen.getByLabelText('reader.settings.theme.light');
    expect(lightButton).toHaveAttribute('aria-pressed', 'true');

    const darkButton = screen.getByLabelText('reader.settings.theme.dark');
    expect(darkButton).toHaveAttribute('aria-pressed', 'false');
  });

  it('calls onSetTheme when a theme button is clicked', () => {
    render(<ReaderSettingsPanel {...mockProps} />);
    const darkButton = screen.getByLabelText('reader.settings.theme.dark');
    fireEvent.click(darkButton);
    expect(mockProps.onSetTheme).toHaveBeenCalledWith('dark');
  });

  it('shows font settings when not fixed-layout', () => {
    render(<ReaderSettingsPanel {...mockProps} isFixedLayout={false} />);
    expect(screen.getByLabelText(/reader\.settings\.fontSize\.medium/)).toBeTruthy();
    expect(screen.getByText('reader.fontFamily')).toBeTruthy();
  });

  it('hides font size controls when fixed-layout', () => {
    render(<ReaderSettingsPanel {...mockProps} isFixedLayout={true} />);
    expect(screen.queryByText('reader.fontSize')).toBeNull();
    expect(screen.queryByText('reader.fontFamily')).toBeNull();
    expect(screen.queryByText('settings.lineHeight')).toBeNull();
    expect(screen.queryByText('settings.pageWidth')).toBeNull();
  });

  it('shows line-height controls when not fixed-layout', () => {
    render(<ReaderSettingsPanel {...mockProps} isFixedLayout={false} />);
    expect(screen.getByText('settings.lineHeight')).toBeTruthy();
    expect(screen.getByLabelText('settings.lineHeight.2')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('calls onSetLineHeight when a line-height button is clicked', () => {
    render(<ReaderSettingsPanel {...mockProps} />);
    fireEvent.click(screen.getByLabelText('settings.lineHeight.3'));
    expect(mockProps.onSetLineHeight).toHaveBeenCalledWith(3);
  });

  it('shows page-width controls when not fixed-layout', () => {
    render(<ReaderSettingsPanel {...mockProps} isFixedLayout={false} />);
    expect(screen.getByText('settings.pageWidth')).toBeTruthy();
    expect(screen.getByLabelText('settings.pageWidth.normal')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('calls onSetPageWidth when a page-width button is clicked', () => {
    render(<ReaderSettingsPanel {...mockProps} />);
    fireEvent.click(screen.getByLabelText('settings.pageWidth.wide'));
    expect(mockProps.onSetPageWidth).toHaveBeenCalledWith('wide');
  });

  it('hides line-height section when no setter is provided', () => {
    render(<ReaderSettingsPanel {...mockProps} onSetLineHeight={undefined} />);
    expect(screen.queryByText('settings.lineHeight')).toBeNull();
  });

  it('hides page-width section when no setter is provided', () => {
    render(<ReaderSettingsPanel {...mockProps} onSetPageWidth={undefined} />);
    expect(screen.queryByText('settings.pageWidth')).toBeNull();
  });

  it('shows fixed layout indicator when isFixedLayout is true', () => {
    render(<ReaderSettingsPanel {...mockProps} isFixedLayout={true} />);
    expect(screen.getByText('reader.settings.fixedLayout')).toBeTruthy();
  });

  it('does not show fixed layout indicator when isFixedLayout is false', () => {
    render(<ReaderSettingsPanel {...mockProps} isFixedLayout={false} />);
    expect(screen.queryByText('reader.settings.fixedLayout')).toBeNull();
  });

  it('hides the AI section when no setter is provided', () => {
    render(<ReaderSettingsPanel {...mockProps} onSetAiEnabled={undefined} />);
    expect(screen.queryByText('reader.settings.ai.title')).toBeNull();
  });

  it('renders the AI opt-in section and calls onSetAiEnabled', () => {
    render(<ReaderSettingsPanel {...mockProps} aiEnabled={false} />);
    const checkbox = screen.getByRole('checkbox');
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    expect(mockProps.onSetAiEnabled).toHaveBeenCalledWith(true);
  });

  it('reflects an enabled AI state on the checkbox', () => {
    render(<ReaderSettingsPanel {...mockProps} aiEnabled={true} />);
    expect(screen.getByRole('checkbox')).toBeChecked();
  });
});
