# Dogfood Evidence Capture Commands

## Interactive / Behavioral Issues (functional, UX, console errors on action)

1. **Start a repro video** *before* reproducing:

```bash
agent-browser --session {SESSION} record start {OUTPUT_DIR}/videos/issue-{NNN}-repro.webm
```

2. **Walk through steps at human pace** (pause 1-2s between actions, screenshot each step):

```bash
agent-browser --session {SESSION} screenshot {OUTPUT_DIR}/screenshots/issue-{NNN}-step-1.png
sleep 1
# Perform action (click, type, etc.)
sleep 1
agent-browser --session {SESSION} screenshot {OUTPUT_DIR}/screenshots/issue-{NNN}-step-2.png
sleep 1
```

3. **Capture the broken state** with an annotated screenshot and stop recording:

```bash
sleep 2
agent-browser --session {SESSION} screenshot --annotate {OUTPUT_DIR}/screenshots/issue-{NNN}-result.png
agent-browser --session {SESSION} record stop
```

4. Write numbered repro steps in the report, each referencing its screenshot.

## Static / Visible-on-Load Issues (typos, clipped text, layout, on-load console errors)

A single annotated screenshot is sufficient (set **Repro Video** to `N/A`):

```bash
agent-browser --session {SESSION} screenshot --annotate {OUTPUT_DIR}/screenshots/issue-{NNN}.png
```
