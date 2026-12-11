# ADR-1014: Isolated and complete preview demo provisioning

**Status:** Accepted

## Decision

- Production remains production: `ENVIRONMENT=production` always rejects demo seeding and demo-session endpoints. An allowlist never overrides that signal.
- Deployed demos use the existing distinct preview D1 binding and a distinct preview R2 bucket declared in the root Pages configuration. A provisioning command checks the target resources against production before any mutation.
- Demo administrator accounts remain disabled outside local development unless explicitly enabled for an isolated preview. Provisioning requires a deliberate admin option; runtime disabled/compromised-account and MFA guards remain intact.
- Preview provisioning applies schema migrations, invokes the existing account seed, uploads a generated valid sample EPUB, reads it back and verifies its byte length and SHA-256, then records its file metadata. It must refuse to replace a non-demo book or user.
- The `/file-url` endpoint fails closed when R2 reports the indexed EPUB missing; the Render-origin browser smoke checks the actual file response and rendered chapter text.
- Active demo objects must be excluded from bucket-wide lifecycle expiry and cleanup while their D1 `book_files` rows reference them.
- Root builds explicitly pass and hash frontend demo variables. Autofill selects the configured demo book so it can be used from the default login route.
- Demo endpoints use the existing D1-backed rate-limit fallback when Pages has no Durable Object binding.

## Validation and consequences

- Validate seed read-back mismatch before D1 file metadata writes, missing-object 404 behavior, and a real Render-origin EPUB-content smoke. A local browser journey must read actual sample chapter text; login or toolbar visibility alone is insufficient.

Cloudflare resources and deployment secrets still require operator provisioning. Opening this PR does not create resources, seed a remote database or deploy a site.

An unavailable online audit is a validation gap, not a successful security check. Preserve the failing scanner and publish the change for review with the gap disclosed; required CI must complete before merge.
