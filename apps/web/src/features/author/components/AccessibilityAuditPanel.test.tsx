import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AuthorPublication } from '@do-epub-studio/shared';
import { PublishModal } from './PublishModal';

function makePublication(overrides?: Partial<AuthorPublication>): AuthorPublication {
  return {
    title: 'Accessible Handbook',
    creators: ['Ada Author'],
    language: 'en',
    stylesheetAssetIds: [],
    accessibility: {
      accessModes: ['textual'],
      accessModeSufficient: ['textual'],
      features: ['structuralNavigation', 'tableOfContents', 'readingOrder'],
      hazards: ['none'],
      summary: 'Text-only book with structural headings and table of contents.',
    },
    chapters: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        order: 0,
        title: 'Chapter 1',
        contentHtml: '<h2>Overview</h2><p>Accessible content.</p>',
      },
    ],
    ...overrides,
  };
}

describe('PublishModal AccessibilityAuditPanel', () => {
  it('shows clean automated status with explicit non-certification notice when no advisories exist', () => {
    render(
      <PublishModal
        isOpen={true}
        onClose={vi.fn()}
        publication={makePublication()}
        publishResult={null}
        publishError={null}
        isPublishing={false}
        onPublish={vi.fn()}
        onBackToBooks={vi.fn()}
      />,
    );

    expect(screen.getByText('EPUB Accessibility 1.1')).toBeVisible();
    expect(screen.getByText(/not an accessibility certification/i)).toBeVisible();
    expect(screen.getByText(/No automated accessibility advisories found/i)).toBeVisible();
  });

  it('surfaces live warnings for missing alt text and skipped heading levels', () => {
    render(
      <PublishModal
        isOpen={true}
        onClose={vi.fn()}
        publication={makePublication({
          chapters: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              order: 0,
              title: 'Chapter 1',
              contentHtml:
                '<h4>Skipped heading</h4><p><img src="asset:22222222-2222-4222-8222-222222222222" /></p>',
            },
          ],
        })}
        publishResult={null}
        publishError={null}
        isPublishing={false}
        onPublish={vi.fn()}
        onBackToBooks={vi.fn()}
      />,
    );

    expect(screen.getByText(/not an accessibility certification/i)).toBeVisible();
    expect(screen.getByText(/lack descriptive alt text/i)).toBeVisible();
    expect(screen.getByText(/skips 1 heading level/i)).toBeVisible();
    expect(screen.getByText(/2 warning advisories should be reviewed/i)).toBeVisible();
  });
});
