/** Security-focused content payloads used by the #1483 EPUB corpus. */
export function xxeBody(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html [
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
]>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>XXE</title><meta charset="utf-8"/></head>
<body><p>Before entity.</p><p>&xxe;</p><p>After entity.</p></body></html>`;
}

export function scriptedBody(): string {
  return [
    '<script>alert("xss")</script>',
    '<style>body { display: none; }</style>',
    '<div onmouseover="evil()" onload="evil()" onclick="alert(1)">Event handlers</div>',
    '<button onclick="alert(1)">Click me</button>',
    '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" onclick="alert(1)"/></svg>',
  ].join('\n');
}

export function svgScriptBody(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">',
    '  <script>alert("svg-xss")</script>',
    '  <rect width="100" height="100" onload="alert(2)" onclick="alert(3)"/>',
    '  <animate attributeName="x" from="0" to="100" onbegin="alert(4)"/>',
    '  <foreignObject><iframe src="https://invalid.example/"></iframe></foreignObject>',
    '</svg>',
  ].join('\n');
}

export function unsafeSchemesBody(): string {
  return [
    '<a href="javascript:alert(1)">javascript</a>',
    '<a href="vbscript:msgbox(1)">vbscript</a>',
    '<a href="file:///etc/passwd">file</a>',
    '<a href="cid:not-a-real-cid">cid</a>',
    '<a href="data:text/plain,hello">data</a>',
    '<img src="data:text/html,<script>alert(1)</script>" alt="data uri"/>',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml,<svg onload=alert(1)>"/></svg>',
  ].join('\n');
}

export function urlEdgeCasesBody(): string {
  return [
    '<a href="java\nscript:alert(1)">newline in scheme</a>',
    '<a href="javas%63ript:alert(1)">percent-encoded scheme</a>',
    '<a href="\\javascript:alert(1)">backslash scheme</a>',
    '<a href="   javascript:alert(1)">whitespace prefix</a>',
    '<a href="JaVaScRiPt:alert(1)">mixed case</a>',
    '<img src="//evil.example/x.png" alt="scheme-relative"/>',
    '<a href="https://invalid.example/nav">absolute https link</a>',
  ].join('\n');
}
