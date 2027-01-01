import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ContentExitControl } from './ContentExitControl';

/**
 * The exit control is the app-owned forward-Tab stop after the sandboxed
 * publication frame (issue #1650). Its contract is narrow: render a focusable
 * control and, when activated, move focus back into the reader toolbar.
 */
describe('ContentExitControl', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders a keyboard-activatable button', () => {
    render(<ContentExitControl />);
    const control = screen.getByTestId('reader-content-exit');
    expect(control.tagName).toBe('BUTTON');
    expect(control.getAttribute('type')).toBe('button');
    expect(control.textContent?.trim().length ?? 0).toBeGreaterThan(0);
  });

  it('moves focus to the first reader-toolbar control when activated', () => {
    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-container-name', 'reader-toolbar');
    const firstButton = document.createElement('button');
    firstButton.textContent = 'Contents';
    toolbar.appendChild(firstButton);
    document.body.appendChild(toolbar);

    render(<ContentExitControl />);
    fireEvent.click(screen.getByTestId('reader-content-exit'));

    expect(document.activeElement).toBe(firstButton);
  });

  it('skips disabled controls when choosing the focus target', () => {
    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-container-name', 'reader-toolbar');
    const disabled = document.createElement('button');
    disabled.disabled = true;
    const enabled = document.createElement('button');
    enabled.textContent = 'Search';
    toolbar.append(disabled, enabled);
    document.body.appendChild(toolbar);

    render(<ContentExitControl />);
    fireEvent.click(screen.getByTestId('reader-content-exit'));

    expect(document.activeElement).toBe(enabled);
  });

  it('focuses the toolbar region when it has no focusable controls', () => {
    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-container-name', 'reader-toolbar');
    document.body.appendChild(toolbar);

    render(<ContentExitControl />);
    fireEvent.click(screen.getByTestId('reader-content-exit'));

    expect(document.activeElement).toBe(toolbar);
    expect(toolbar.getAttribute('tabindex')).toBe('-1');
  });

  it('is a no-op when the reader toolbar is absent', () => {
    render(<ContentExitControl />);
    const control = screen.getByTestId('reader-content-exit');
    expect(() => fireEvent.click(control)).not.toThrow();
  });
});
