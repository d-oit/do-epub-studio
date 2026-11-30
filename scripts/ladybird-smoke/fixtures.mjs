/**
 * Deterministic fixture pages for the Ladybird alpha smoke harness
 * (issue #1524), shared by `run-smoke.mjs` and its stub-driver tests.
 *
 * Content mirrors the curated multilingual corpus categories
 * (`packages/testkit/src/multilingual-epub-factory.ts`): RTL/bidi, vertical
 * writing, CJK punctuation, ruby, and embedded SVG. All strings are static —
 * no network, no binaries, no third-party content.
 */

export const FIXTURE_ORIGIN = 'https://ladybird-smoke.local';

export const FIXTURE_CSS = `
body { margin: 16px; font-family: serif; }
.bidi-run { unicode-bidi: isolate; }
.vertical { writing-mode: vertical-rl; text-orientation: mixed; }
.svg-box { width: 96px; height: 96px; }
`;

export const FIXTURE_SCRIPT = `
window.__smokeErrors = [];
window.addEventListener('error', function (event) {
  window.__smokeErrors.push(String(event.message));
});
window.addEventListener('unhandledrejection', function (event) {
  window.__smokeErrors.push(String(event.reason));
});
`;

export const FIXTURES = [
  {
    id: 'ar-rtl',
    lang: 'ar',
    dir: 'rtl',
    title: 'دخان RTL',
    body: '<p id="p1">هذه فقرة عربية مع <span lang="en" class="bidi-run">English run</span> داخل النص.</p><p><a id="next" href="/ja-vertical.html">الفصل التالي</a></p>',
    checks: [
      {
        name: 'heading-visible',
        script: 'return document.querySelector("h1") !== null;',
        expect: true,
        classification: 'application-defect',
      },
      {
        name: 'rtl-direction',
        script: 'return getComputedStyle(document.body).direction;',
        expect: 'rtl',
        classification: 'engine-limitation',
      },
      {
        name: 'bidi-isolation',
        script: 'return getComputedStyle(document.querySelector(".bidi-run")).unicodeBidi;',
        expect: 'isolate',
        classification: 'engine-limitation',
      },
    ],
  },
  {
    id: 'he-rtl',
    lang: 'he',
    dir: 'rtl',
    title: 'עשן RTL',
    body: '<p id="p1">פסקה בעברית הנקראת מימין לשמאל.</p>',
    checks: [
      {
        name: 'rtl-direction',
        script: 'return getComputedStyle(document.body).direction;',
        expect: 'rtl',
        classification: 'engine-limitation',
      },
    ],
  },
  {
    id: 'ja-vertical',
    lang: 'ja',
    title: '縦書き',
    body: '<div id="v1" class="vertical"><p>縦書きの文章です。句読点、「かぎかっこ」も保持されます。</p></div>',
    checks: [
      {
        name: 'vertical-writing-mode',
        script: 'return getComputedStyle(document.querySelector("#v1")).writingMode;',
        expect: 'vertical-rl',
        classification: 'engine-limitation',
      },
      {
        name: 'cjk-punctuation-preserved',
        script:
          'return document.querySelector("#v1").textContent.includes("、") && document.querySelector("#v1").textContent.includes("「");',
        expect: true,
        classification: 'application-defect',
      },
    ],
  },
  {
    id: 'zh-ruby',
    lang: 'zh',
    title: '注音',
    body: '<p id="p1"><ruby>汉<rt>hàn</rt></ruby><ruby>字<rt>zì</rt></ruby></p>',
    checks: [
      {
        name: 'ruby-rt-present',
        script: 'return document.querySelectorAll("ruby rt").length;',
        expect: 2,
        classification: 'engine-limitation',
      },
    ],
  },
  {
    id: 'svg-image',
    lang: 'en',
    title: 'SVG and images',
    body: '<svg id="svg1" class="svg-box" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" fill="currentColor"/></svg><p><a id="next" href="/ar-rtl.html">back</a></p>',
    checks: [
      {
        name: 'svg-rendered',
        script:
          'const rect = document.querySelector("#svg1 rect"); return rect !== null && rect.getBoundingClientRect().width > 0;',
        expect: true,
        classification: 'engine-limitation',
      },
    ],
  },
  {
    id: 'mixed-bidi',
    lang: 'en',
    title: 'Mixed script',
    body: '<p id="p1">Latin text with <span dir="rtl" lang="ar" class="bidi-run">عربي</span> inline and <span lang="ja">日本語</span> after.</p>',
    checks: [
      {
        name: 'rtl-run-isolated',
        script: 'return getComputedStyle(document.querySelector(".bidi-run")).unicodeBidi;',
        expect: 'isolate',
        classification: 'engine-limitation',
      },
      {
        name: 'cjk-text-present',
        script: 'return document.body.textContent.includes("日本語");',
        expect: true,
        classification: 'application-defect',
      },
    ],
  },
];
