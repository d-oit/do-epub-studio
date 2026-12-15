# Agent Capability Mapping

Mapping of agent types to task requirements.

## Available Agents

| Agent Type | Best For |
|------------|----------|
| `cloudflare-worker-api` | Worker/API development, Cloudflare Workers |
| `turso-db` | Database schema, migrations, queries |
| `reader-ui-ux` | React UI components, EPUB reader |
| `testing-strategy` | Test planning, execution, coverage |
| `code-review-assistant` | PR reviews, code quality |
| `security-code-auditor` | Security reviews, vulnerability scanning |
| `accessibility-auditor` | WCAG compliance, a11y testing |
| `epub-rendering-and-cfi` | EPUB parsing, CFI navigation |
| `pwa-offline-sync` | Offline capabilities, sync logic |

## Skill Mapping

| Task Type | Primary Skill |
|-----------|---------------|
| API Development | cloudflare-worker-api |
| Database Work | turso-schema-migrations |
| UI Components | reader-ui-ux |
| Tests | testing-strategy |
| Security | security-code-auditor |
| Accessibility | accessibility-auditor |
| Quality | code-quality |
| Multi-agent coordination | goap-agent |
| Planning | goap-agent (references/decomposition-patterns.md) |
| Architectural decisions | triz-analysis |
