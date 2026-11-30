# Output Format and Skill Structure

## Dictionary Response

```python
{
    "url": "https://example.com/docs",
    "content": "# Documentation\n\n...",
    "source": "exa_mcp",
    "score": 0.87,
    "metrics": {
        "latency_ms": 1234,
        "providers_attempted": ["exa_mcp"],
        "cache_hit": False
    }
}
```

## Directory Layout

```text
do-web-doc-resolver/
├── SKILL.md              # Entrypoint & overview
├── requirements.txt      # Python dependencies
├── pyproject.toml        # Package metadata & tool config
├── __init__.py           # Re-exports resolve, resolve_url, resolve_query
├── __main__.py           # CLI entry point (python -m do-web-doc-resolver)
├── scripts/              # resolve.py, models.py, providers_impl.py, quality.py, routing.py, circuit_breaker.py
├── tests/                # conftest.py, test_resolve.py
└── references/           # CASCADE.md, CLI.md, CONFIG.md, PROVIDERS.md, RUST_CLI.md, TESTING.md
```
