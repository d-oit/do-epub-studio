# Ladybird Alpha EPUB Reader Smoke Experiment (issue #1524)

**Status:** experimental — evidence gathering only.

Ladybird is an independent browser engine, currently in public alpha. Because
it is neither Chromium nor WebKit, it can expose real reader compatibility
gaps that the existing Chromium/WebKit Playwright matrix cannot see. This
experiment runs a small, deterministic smoke harness against the Ladybird
WebDriver so failures can be captured, classified, and triaged.

**Ladybird is NOT a supported production browser target.** Results from this
experiment never gate merges or releases.

## What the harness does

`scripts/ladybird-smoke/run-smoke.mjs`:

- launches the Ladybird WebDriver (`ladybird-driver`) headless on loopback
  only, speaking its W3C WebDriver HTTP protocol directly (Ladybird is not a
  Playwright backend);
- serves a deterministic fixture book generated in-process — the same content
  categories as the multilingual reader corpus (`packages/testkit/src/
multilingual-epub-factory.ts`): RTL (Arabic/Hebrew), vertical writing
  (Japanese), CJK punctuation, ruby, bidi isolation, and embedded SVG — via
  the driver's `--resource-map` (no network, no local server);
- per fixture: loads the page, runs JS checks (direction, writing mode, ruby
  presence, bidi isolation, SVG rendering), captures a screenshot;
- writes `test-results/ladybird-smoke/report.json` (machine-readable verdicts
  with a classification per failure), `screenshots/`, and `webdriver.log`.

Failure classification:

| Classification          | Meaning                                                         |
| ----------------------- | --------------------------------------------------------------- |
| `application-defect`    | Content/parsing-level check failed — likely a reader defect     |
| `engine-limitation`     | Computed-style/rendering check failed — likely an engine gap    |
| `webdriver-unsupported` | The WebDriver endpoint/feature is not implemented by the driver |
| `alpha-instability`     | Crash/disconnect/screenshot failure — alpha stability issue     |

## Run it locally (opt-in)

Requires a Ladybird alpha build with the `ladybird-driver` binary (see
<https://ladybird.org/> for downloads and
<https://github.com/LadybirdBrowser/ladybird/blob/master/Documentation/WebDriver.md>
for the WebDriver protocol).

```bash
LADYBIRD_DRIVER_BIN=/path/to/ladybird-driver \
  node scripts/ladybird-smoke/run-smoke.mjs

# Options: --port <port> (default: ephemeral), --deadline-ms <ms>,
#          --output-dir <dir> (default: test-results/ladybird-smoke)
```

The harness exits `0` when all checks pass **or when no driver is
configured** — absence of the binary is a skip, not a failure. Set
`LADYBIRD_SMOKE_OFF=1` to disable it unconditionally (CI profiles may set
this).

## CI (scheduled, opt-in, never required)

`.github/workflows/ladybird-smoke.yml` runs the harness on `workflow_dispatch`
and a weekly schedule **only when the repository variable
`LADYBIRD_SMOKE_ENABLED` is set to `1`** and a driver binary URL is provided
via `LADYBIRD_DRIVER_URL`. It is never a required check and does not affect
PR duration.

## Recording results

After a run, copy `report.json` into an experiment note under
`docs/experiments/` (create on first use), summarize per classification, and
file reader defects separately with a minimized fixture per the corpus
regression policy (`docs/epub-corpus-regression-policy.md`). Engine-side
issues belong upstream at
<https://github.com/LadybirdBrowser/ladybird/issues>.

## Non-goals

- Not replacing Chromium, Firefox, or WebKit coverage.
- Not adding Ladybird as a runtime or CI-required dependency; no third-party
  EPUB content is downloaded.
- Not claiming general EPUB/PWA compatibility from the small smoke suite.
