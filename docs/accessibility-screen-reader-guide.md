# Screen-Reader Acceptance Session Guide

This guide walks a human tester through the manual NVDA/VoiceOver acceptance
session required by [issue #1650](https://github.com/d-oit/do-epub-studio/issues/1650)
(GOAP-1017, issue #1418). It is the remaining manual acceptance step after the
keyboard-only session recorded in
[accessibility-manual-test-record.md](accessibility-manual-test-record.md).

**This guide does not replace the manual session. It prepares everything around
it so the tester can focus on observation and recording.**

## What is already verified (automated)

Before starting, confirm the structural prerequisite tests pass:

```bash
pnpm --filter @do-epub-studio/e2e exec playwright test a11y-screen-reader-prerequisites
```

These tests verify — without a screen reader — that:

- The EPUB content `<iframe>` has a non-empty accessible name (`title`)
- The iframe is sandboxed without `allow-scripts`
- Keyboard focus can enter the content frame by Tab (landing on the first
  in-content link) and leave it in both directions: Tab past the last
  in-content focusable stops on the reader's "Exit book content" control, and
  Shift+Tab from the first in-content focusable returns to the reader toolbar
- Activating the "Exit book content" control moves focus into the reader toolbar
- Heading hierarchy has no skipped levels (h1 → h2 → h3)
- All in-content links have discernible text
- The data table has a caption and scoped header cells
- Language changes carry `lang` attributes
- The informative image has non-empty `alt` text
- The contents dialog traps focus and restores it on Escape
- Chapter navigation via the contents dialog updates rendered content
- Lists are proper `ul`/`ol` structures with `li` children
- The publication `<html>` element declares a language

If any of these fail, **stop and file a defect** — the manual session would
produce misleading results on a structurally broken build.

## The test fixture

The session uses `buildScreenReaderEpub()` from `@do-epub-studio/testkit`
(`packages/testkit/src/screen-reader-epub-factory.ts`). It is a deterministic,
synthetic reflowable EPUB 3.0 publication:

| Property   | Value                                                        |
| ---------- | ------------------------------------------------------------ |
| Fixture ID | `screen-reader-reflow`                                       |
| Title      | Accessible Reading Journey                                   |
| Identifier | `urn:uuid:screen-reader-reflow-0001`                         |
| Language   | `en`                                                         |
| Chapters   | 3 (Getting Started, Data and Language, Images and Landmarks) |
| Rendition  | Reflowable (no fixed-layout metadata)                        |

### Chapter contents

**Chapter 1 — Getting Started**

- One `h1`, two `h2`, one `h3` (tests heading-level navigation)
- Unordered list with 3 items (tests list navigation)
- In-content links to chapter 2 and to a fragment within chapter 1

**Chapter 2 — Data and Language**

- Data table with `caption`, `thead`, `th scope="col"`, `th scope="row"`
- Language changes: `lang="fr"` and `lang="de"` spans
- Ordered list with 3 items
- Links to chapters 1 and 3

**Chapter 3 — Images and Landmarks**

- Informative SVG image with descriptive `alt` text
- Links back to chapters 1 and 2
- Summary paragraph

The navigation document includes both `epub:type="toc"` and
`epub:type="landmarks"` (with `bodymatter`) navs.

All content is original generated text. No private EPUB text, no user data, no
network requests, no scripts.

## Prerequisites for the tester

- **Windows:** NVDA 2024.1 or later (free from [nvaccess.org](https://www.nvaccess.org/))
- **macOS:** VoiceOver (built-in; Cmd+F5 to toggle)
- A supported browser: current Chrome, Edge, or Firefox on Windows; Safari on macOS
- The application running locally or on a preview deployment
- This repository checked out at the commit under test

## Session procedure

Record every step in a copy of the template in
[accessibility-manual-test-record.md](accessibility-manual-test-record.md).
Use **Pass**, **Fail**, **Not tested**, or **Not applicable** for each row.

### 0. Record session metadata

Fill in the Session block of the record template:

- Date/time and time zone
- Tester name/role
- OS and version
- Browser and version
- **Screen reader and version** (e.g. "NVDA 2024.4.2" or "VoiceOver macOS 15.2")
- App version / commit SHA (`git rev-parse HEAD`)
- Fixture identity: `screen-reader-reflow` / `urn:uuid:screen-reader-reflow-0001`

### 1. Frame entry and exit

1. Navigate to the reader route and wait for the publication to render.
2. Using the screen reader's navigation commands, move focus to the publication
   content frame.
3. **Record:** What does the screen reader announce when focus enters the frame?
   Is the frame name informative?
4. Navigate within the frame content (see steps 2–5 below).
5. Use the screen reader's command to leave the frame and return to the reader
   toolbar controls. Two routes exist, and both should be tried:
   - Tab forward past the last in-content focusable. Focus stops on the
     visually hidden "Exit book content" control, which appears when focused;
     activate it to move focus into the reader toolbar.
   - Shift+Tab from the first in-content focusable, which returns focus to the
     reader toolbar directly.
6. **Record:** Can you leave the frame? Where does focus land? Is the target
   control announced correctly? Does the "Exit book content" control appear
   visually when focused, and is its name announced?

**Expected:** The frame has an informative name (the publication title). Focus
can enter and leave in both directions. No keyboard trap.

The "Exit book content" control exists because the publication frame is the last
focusable subtree in the reader document. Without it, the engines diverge at the
end of the content: Chromium drops focus to `document.body`, while Firefox wraps
back into the frame. The control gives both engines one deterministic stop. A
defect in this direction is an application defect, not a fixture limitation —
report it.

### 2. Heading navigation

1. Enter the content frame on chapter 1 ("Getting Started").
2. Use the screen reader's heading-navigation command (NVDA: `H`; VoiceOver:
   `VO+Cmd+H`) to move through headings.
3. **Record:** The announced heading text and level for each heading. Verify
   the sequence is: h1 "Getting Started" → h2 "Orientation" → h3 "A Deeper
   Level" → h2 "A Simple List".
4. Verify no heading level is skipped in the announcement.

**Expected:** Each heading is announced with its correct level and text. The
hierarchy matches the visual structure.

### 3. Link navigation

1. Use the screen reader's link-navigation command (NVDA: `K`; VoiceOver:
   `VO+Cmd+L`) to move through links in chapter 1.
2. **Record:** The announced text of each link. Verify each link's purpose is
   clear from its text alone.
3. Activate the link to chapter 2 and confirm the content changes.

**Expected:** Every link has discernible, meaningful text. Activating a link
navigates to the correct target.

### 4. List navigation

1. In chapter 1, navigate to the unordered list.
2. Use the screen reader's list-navigation command (NVDA: `I` for list items).
3. **Record:** Is the list announced as a list? How many items? Does each item
   get announced distinctly?

**Expected:** The list is announced with its item count. Each `li` is a
separate navigation stop.

### 5. Chapter switching via contents dialog

1. Leave the content frame and navigate to the reader toolbar.
2. Activate the **Contents** button.
3. **Record:** Is the dialog announced? Does focus move into it? Are the
   chapter links announced?
4. Select "Data and Language" (chapter 2).
5. **Record:** Does the content change? Where does focus go after selection?
6. Open the Contents dialog again and press Escape.
7. **Record:** Is focus restored to the Contents button?

**Expected:** The dialog is announced as a dialog. Focus is contained while
open. Escape restores focus to the trigger. Chapter selection updates the
rendered content.

### 6. Table navigation (chapter 2)

1. Navigate to chapter 2 using the contents dialog.
2. Use the screen reader's table-navigation command (NVDA: `Ctrl+Alt+Arrow`
   keys; VoiceOver: `VO+Cmd+T` then arrow keys).
3. **Record:** Is the caption announced? Are column and row headers announced
   when moving between cells?

**Expected:** The caption "Seasonal rainfall in millimetres" is announced.
Column headers ("Season", "Rainfall (mm)", "Notes") and row headers ("Spring",
"Summer", etc.) are announced with their cells.

### 7. Language changes (chapter 2)

1. Read through the "Language Changes" section.
2. **Record:** Does the screen reader switch pronunciation/voice for the
   `lang="fr"` and `lang="de"` spans?

**Expected:** The French and German phrases are pronounced with the
appropriate language voice (depends on installed TTS voices).

### 8. Image alternatives (chapter 3)

1. Navigate to chapter 3 using the contents dialog.
2. Navigate to the image.
3. **Record:** What alternative text is announced?

**Expected:** The `alt` text "A blue circle above a green square, connected by
a vertical line" is announced.

## Recording results

Use the screen-reader session template appended to
[accessibility-manual-test-record.md](accessibility-manual-test-record.md).
For each procedure row, record:

- **Actions performed:** The exact keys/commands used
- **Expected behavior:** What should happen
- **Result:** Pass / Fail / Not tested / Not applicable
- **Actual announcements:** What the screen reader actually said (paraphrased;
  do not paste copyrighted TTS output verbatim)
- **Defect ID or notes:** Link any reproducible defect

### Distinguishing defect types

Classify each failure as one of:

- **App defect:** A problem in the reader application chrome (toolbar, dialogs,
  frame element, focus management). File as a new issue labeled `a11y`.
- **Fixture limitation:** A problem caused by the synthetic fixture's simplified
  content (e.g. missing complexity the fixture was not designed to test). Note
  it as a coverage limit, not a defect.
- **Publication content defect:** A problem in the EPUB content itself. For
  this synthetic fixture, report it as a fixture issue.

### Retest rule

If a step fails, fix the defect, then **retest the failed step** before marking
it passed. Do not mark a step passed based on a code change alone — the screen
reader must actually observe the corrected behavior.

## What this session does NOT establish

- WCAG conformance or certification (see
  [accessibility.md](accessibility.md) for the evidence boundary)
- Coverage of fixed-layout publications (this fixture is reflowable only)
- Coverage of image-heavy, math, or scripted publications
- Compatibility with every screen-reader/browser combination (only the recorded
  combination is tested)

## After the session

1. Append the completed record to
   [accessibility-manual-test-record.md](accessibility-manual-test-record.md).
2. Update the GOAP-1017 completion record in
   `plans/1017-goap-open-github-issues-1414-1419.md` with the evidence link.
3. Update `docs/accessibility.md` if any new limitations were discovered.
4. Comment on issue #1650 with the evidence link and remaining limits.
