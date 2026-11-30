---
version: "1.1.0"
name: security-code-auditor
description: >
  Perform read-only security audits of auth, EPUB parsing, signed URLs, and offline sync. Not for implementing auth features (use secure-invite-and-access).
category: quality
allowed-tools: Read Grep Glob
license: MIT
---

# Security Code Auditor

Perform security audits on d.o.EPUB Studio code, focusing on the project's specific security requirements.

## d.o.EPUB Studio Security Scope

### Critical Areas to Audit

- **Authentication**: Password hashing, session management, token generation
- **Authorization**: Permission grants, access validation, session revocation
- **EPUB Handling**: HTML sanitization, content extraction, file validation
- **Signed URLs**: Expiration, scope validation, URL generation
- **Offline Sync**: Conflict resolution, data integrity, cache security

### Excluded from Scope

- Network penetration testing
- Social engineering
- Physical security

## Audit Workflow

### 1. Identify Attack Surface

```
1. Authentication endpoints (/api/auth/*)
2. Book access endpoints (/api/books/*)
3. EPUB parsing (apps/web/lib/epub/)
4. Offline storage (IndexedDB, Service Workers)
```

### 2. Static Analysis Checklist

- [ ] SQL/NoSQL injection in database queries
- [ ] Command injection in file processing
- [ ] Insecure deserialization
- [ ] Hardcoded secrets or credentials
- [ ] Insufficient input validation
- [ ] Missing authorization checks

### 3. EPUB Security

```typescript
// BAD: Unsafe innerHTML
element.innerHTML = epubContent;

// GOOD: Sanitize before rendering
import DOMPurify from 'isomorphic-dompurify';
const clean = DOMPurify.sanitize(epubContent, {
  ALLOWED_TAGS: ['p', 'span', 'div', 'a'],
  ALLOWED_ATTR: ['class', 'href']
});
```

### 4. Configuration Review

- [ ] CORS policies for API endpoints
- [ ] Security headers (CSP, HSTS)
- [ ] Turso auth token exposure
- [ ] Cloudflare R2 credentials
- [ ] Session timeout settings

## d.o.EPUB Studio Anti-Patterns

### Hardcoded Secrets

```typescript
// BAD
const API_KEY = 'YOUR_API_KEY_HERE';

// GOOD
const API_KEY = process.env.EPUB_API_KEY;
```

### Unsafe EPUB HTML

```typescript
// BAD - XSS vulnerability
document.write(epubHtmlContent);

// GOOD - Use DOMPurify
import sanitize from 'dompurify';
const safe = sanitize(rawContent, { RETURN_TRUSTED_TYPE: false });
```

### Public File URLs

```typescript
// BAD - Direct public URL
return `https://bucket.r2.dev/${bookId}`;

// GOOD - Signed URL with expiration
return generateSignedUrl(bookId, { expiresIn: '15m' });
```

## Vulnerability Severity

| Level | Examples | Response |
|-------|----------|----------|
| Critical | RCE, Auth bypass | Immediate fix |
| High | Data exposure, Privilege escalation | 24 hours |
| Medium | Information disclosure | 1 week |
| Low | Best practice | Next sprint |

## Security Rules for d.o.EPUB Studio

1. Never expose Turso auth tokens to frontend
2. Always validate signed URLs server-side
3. Sanitize all EPUB HTML content
4. Validate EPUB file type/size on upload
5. Log all permission changes
6. Hash passwords with Argon2 or bcrypt
7. Revoke sessions immediately on permission revocation

## File-System Path Patterns

Codacy (via `eslint-plugin-security`) flags `fs.*` calls whose first
argument is non-literal — the OWASP path-traversal rule. Three patterns
to apply in this repo:

### Read repo-static files

```typescript
// BAD — Codacy will flag (and so should code review)
import { readFileSync } from 'node:fs';
readFileSync(new URL('./data.json', import.meta.url));

// GOOD — Vite/webpack/rollup config: static import
import data from './data.json';

// GOOD — Node code: literal path joined with __dirname
import { readFileSync } from 'node:fs';
import path from 'path';
readFileSync(path.join(__dirname, 'data.json'), 'utf8');
```

### Read user-supplied paths

```typescript
// BAD — vulnerable to path traversal
const userPath = req.query.file;
readFileSync(`/var/data/${userPath}`);

// GOOD — resolve, normalize, then check the result is inside the
// expected root
import path from 'node:path';
const root = '/var/data';
const resolved = path.resolve(root, userPath);
if (!resolved.startsWith(root + path.sep)) {
  throw new Error('Path escapes data root');
}
readFileSync(resolved);
```

The rule's intent is to block the **first** pattern. The second
pattern with `path.resolve` + `startsWith` guard is the 2026 best
practice from OWASP. Always prefer it over suppressing the rule.

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "`detect-non-literal-fs-filename` is a false positive here, so I'll inline an `eslint-disable`" | The rule blocks `readFileSync(new URL(...))`; the sanctioned fix is literal paths or `path.resolve(root, userPath)` plus a `resolved.startsWith(root + path.sep)` guard — always prefer it over suppressing the rule. |
| "EPUB HTML comes from a vetted upload, so sanitizing is redundant" | Security rule 3: sanitize all EPUB HTML with DOMPurify and a fixed allow-list (`p`, `span`, `div`, `a` / `class`, `href`); `innerHTML` and `document.write` on raw content are the XSS anti-patterns. |
| "The R2 bucket is private, so a direct `bucket.r2.dev/<id>` URL is safe" | Public file URLs are an anti-pattern; signed URLs must be validated server-side and issued with an expiration (`generateSignedUrl(bookId, { expiresIn: '15m' })`). |
| "This is a read-only audit, so configuration review is out of scope" | Configuration review is part of the workflow: CORS, CSP/HSTS headers, Turso auth token exposure, Cloudflare R2 credentials, and session timeouts. |
| "It is only information disclosure, so it can wait for the next sprint" | Severity drives response: Critical (RCE, auth bypass) is immediate, High (data exposure, privilege escalation) is 24 hours, Medium is 1 week. |

## Red Flags

- [ ] `innerHTML`, `document.write`, or `element.innerHTML` receives EPUB content without DOMPurify and an explicit `ALLOWED_TAGS` / `ALLOWED_ATTR` list.
- [ ] An `fs.*` call's first argument is non-literal and there is no `path.resolve` + root-containment check.
- [ ] A Turso auth token, R2 credential, or API key appears as a literal in client-reachable code instead of `process.env.*`.
- [ ] A book-access route returns a `${bookId}`-derived `r2.dev` URL rather than a signed, expiring URL.
- [ ] Passwords are hashed with something other than Argon2/bcrypt (rule 6), or permission revocation leaves sessions live (rule 7).
- [ ] Error responses, logs, or audit output reveal whether an email or book exists.

## References

- `references/security-checklist.md` - Audit checklist
- `references/owasp-top10.md` - OWASP guidelines adapted for EPUB
- [OWASP Path Traversal](https://owasp.org/www-community/attacks/Path_Traversal)
- `eslint-plugin-security` — `detect-non-literal-fs-filename` rule
  docs: <https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-non-literal-fs-filename.md>
- `.agents/skills/codacy/SKILL.md` — Codacy-specific workflow and
  required-check policy.
