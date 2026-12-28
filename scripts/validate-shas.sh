#!/usr/bin/env bash
# Allowed GitHub Action SHAs for security pinning.
# This file is used by scripts/validate-workflows.sh to ensure all external
# actions are pinned to a verified, immutable SHA.

# List of allowed external actions in action@sha format
ALLOWED_SHAS=(
    "actions/cache@1bd1e32a3bdc45362d1e726936510720a7c30a57"
    "actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd"
    "actions/download-artifact@cc203385981b70ca67e1cc392babf9cc229d5806"
    "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020"
    "actions/setup-node@2028fbc5c25fe9cf00d9f06a71cc4710d4507903"
    "actions/stale@b5d41d4e1d5dceea10e7104786b73624c18a190f"
    "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02"
    "cloudflare/wrangler-action@ebbaa1584979971c8614a24965b4405ff95890e0"
    "codecov/codecov-action@e79a6962e0d4c0c17b229090214935d2e33f8354"
    "codecov/codecov-action@75cd11691c0faa626561e295848008c8a7dddffe"
    "dependabot/fetch-metadata@25dd0e34f4fe68f24cc83900b1fe3fe149efef98"
    "github/codeql-action/analyze@60168efe1c415ce0f5521ea06d5c2062adbeed1b"
    "github/codeql-action/init@60168efe1c415ce0f5521ea06d5c2062adbeed1b"
    "pnpm/action-setup@0e279bb959325dab635dd2c09392533439d90093"
    "nick-fields/retry@ad984534de44a9489a53aefd81eb77f87c70dc60"
    "slackapi/slack-github-action@45a88b9581bfab2566dc881e2cd66d334e621e2c"
    "actions/github-script@d746ffe35508b1917358783b479e04febd2b8f71"
    "softprops/action-gh-release@b4309332981a82ec1c5618f44dd2e27cc8bfbfda"
    "chromaui/action@155dfb6e769c37734a53d98ce5f9ceb295e23a60"
    "treosh/lighthouse-ci-action@3e7e23fb74242897f95c0ba9cabad3d0227b9b18"
    "ossf/scorecard-action@f49aabe0b5af0936a0987cfb85d86b75731b0186"
    "actions/attest-build-provenance@a2bbfa25375fe432b6a289bc6b6cd05ecd0c4c32"
    "sigstore/cosign-installer@7e8b541eb2e61bf99390e1afd4be13a184e9ebc5"
    "sigstore/cosign-installer@6f9f17788090df1f26f669e9d70d6ae9567deba6"
    "actions/checkout@df4cb1c069e1874edd31b4311f1884172cec0e10"
    "actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3"
    "ossf/scorecard-action@4eaacf0543bb3f2c246792bd56e8cdeffafb205a"
    "actions/stale@eb5cf3af3ac0a1aa4c9c45633dd1ae542a27a899"
    "actions/labeler@5f867a63be70efff62b767459b009290364495eb"
    "dorny/paths-filter@f3ceefdc7ef57bc2d8560787d4b6c33e44044cec"
    "codecov/codecov-action@fb8b3582c8e4def4969c97caa2f19720cb33a72f"
    "github/codeql-action/init@8aad20d150bbac5944a9f9d289da16a4b0d87c1e"
    "github/codeql-action/analyze@8aad20d150bbac5944a9f9d289da16a4b0d87c1e"
    "chromaui/action@d92ea1ce501f70e8c34745b2c7888648150a368a"
    "actions/labeler@f27b608878404679385c85cfa523b85ccb86e213"
    "chromaui/action@1db61b73b7919508ee8e62336f04bd0aed6da756"
    "actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0"
    "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"
    "actions/attest-build-provenance@0f67c3f4856b2e3261c31976d6725780e5e4c373"
    "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8"
    "github/codeql-action/init@5595ccaf912efad79be6eef63a5619ff05969be3"
    "github/codeql-action/analyze@5595ccaf912efad79be6eef63a5619ff05969be3"
    "github/codeql-action/upload-sarif@5595ccaf912efad79be6eef63a5619ff05969be3"
    "softprops/action-gh-release@718ea10b132b3b2eba29c1007bb80653f286566b"
    "chromaui/action@7ffa9343588f15ff3f4cde30e03cd23204ed6a9c"
    "dorny/paths-filter@9af6e5a9d010d1ae8ec570390b3d793e2b70a402"
    "dorny/paths-filter@b41dfa943b1939b9b646f67753bfe35cf6e4de03"
    "dorny/paths-filter@ceb8a2b8f2d89434be7ff52d3de7ec3738c5cc9d"
    "github/codeql-action/init@54f647b7e1bb85c95cddabcd46b0c578ec92bc1a"
    "github/codeql-action/analyze@54f647b7e1bb85c95cddabcd46b0c578ec92bc1a"
    "chromaui/action@94713c544284a14195de3b50ef24301579f1877e"
    "actions/labeler@b8dd2d9be0f68b860e7dae5dae7d772984eacd6d"
    "actions/stale@1e223db275d687790206a7acac4d1a11bd6fe629"
    "github/codeql-action/init@99df26d4f13ea111d4ec1a7dddef6063f76b97e9"
    "github/codeql-action/analyze@99df26d4f13ea111d4ec1a7dddef6063f76b97e9"
    "github/codeql-action/upload-sarif@60168efe1c415ce0f5521ea06d5c2062adbeed1b"
    "slackapi/slack-github-action@0d95c9a7becc1e6e297d76df9bc735c44f4cbcbc"
    "github/codeql-action/init@7188fc363630916deb702c7fdcf4e481b751f97a"
    "github/codeql-action/analyze@7188fc363630916deb702c7fdcf4e481b751f97a"
    "github/codeql-action/upload-sarif@7188fc363630916deb702c7fdcf4e481b751f97a"
    "softprops/action-gh-release@3d0d9888cb7fd7b750713d6e236d1fcb99157228"
    "slackapi/slack-github-action@dcb1066f776dd043e64d0e8ba94ca15cc7e1875d"
    "github/codeql-action/init@c54b30b7df092240050e69945842bc67aee0f0f4"
    "github/codeql-action/analyze@c54b30b7df092240050e69945842bc67aee0f0f4"
    "github/codeql-action/upload-sarif@c54b30b7df092240050e69945842bc67aee0f0f4"
    "github/codeql-action/init@e4fba868fa4b1b91e1fdab776edc8cfbe6e9fb81"
    "github/codeql-action/analyze@e4fba868fa4b1b91e1fdab776edc8cfbe6e9fb81"
    "github/codeql-action/upload-sarif@e4fba868fa4b1b91e1fdab776edc8cfbe6e9fb81"
    "chromaui/action@8d25a97d902c85f51b6885beb52f92907406772d"
    "chromaui/action@14cfaef73576e69f95f47f60058063f46ca38719"
    "actions/stale@4391f3da665fdf50b6810c1a66712fb9ba21aa93"
    "ossf/scorecard-action@55891bbd73f2425e97637d96e306fc9d491d0b21"
    "ossf/scorecard-action@2d1146689b8cda280b9bc96326124645441f03bc"
    "github/codeql-action/init@ff2f1c621b7f889edc0d3c761ac2e6a3f8cdb0dd"
    "github/codeql-action/analyze@ff2f1c621b7f889edc0d3c761ac2e6a3f8cdb0dd"
    "github/codeql-action/upload-sarif@ff2f1c621b7f889edc0d3c761ac2e6a3f8cdb0dd"
    "github/codeql-action/init@cdf488f595d80d6e07e03d4674febd5ab45fa938"
    "github/codeql-action/analyze@cdf488f595d80d6e07e03d4674febd5ab45fa938"
    "github/codeql-action/upload-sarif@cdf488f595d80d6e07e03d4674febd5ab45fa938"
    "chromaui/action@4cc98810d00b34b8f9e89d454d64a8ac3d088340"
    "softprops/action-gh-release@efb35369e0ad2afab669f228072c1b0d510eae64"
    "chromaui/action@2a0b63f30233c48591844a46d451b9cf68128186"
    "github/codeql-action/init@b96794f015dfd88f77b49b1c93e0fa7110f94c63"
    "github/codeql-action/analyze@b96794f015dfd88f77b49b1c93e0fa7110f94c63"
    "github/codeql-action/upload-sarif@b96794f015dfd88f77b49b1c93e0fa7110f94c63"
    "chromaui/action@259eda5f0e44c0c1eab38b672f1c4c967cc969b7"
# Appended 2026-09-21 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "codecov/codecov-action@303a32d7a59b442fa8d48b6a1cc6825c09c847a5"
    "github/codeql-action/init@1c5b675653bb5c22dbe9b12b556ec555138e09fd"
    "github/codeql-action/analyze@1c5b675653bb5c22dbe9b12b556ec555138e09fd"
    "github/codeql-action/upload-sarif@1c5b675653bb5c22dbe9b12b556ec555138e09fd"
    "chromaui/action@bb3b582719a93c1828c5e520e62992b2937d7889"
# Appended 2026-09-26 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "cloudflare/wrangler-action@25853364521e0d392ece9b0c1e97a4b37b638087"
    "chromaui/action@6b3c2820222d23bad770d57a4ad5e2d1c91f92e9"
# Appended 2026-09-28 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "github/codeql-action/init@2892aa5e19bbd11bc0cff5427e3b750a04d9e3c2"
    "github/codeql-action/analyze@2892aa5e19bbd11bc0cff5427e3b750a04d9e3c2"
    "cloudflare/wrangler-action@953926a2e2182532811c01a25e53647d93bf07c0"
    "github/codeql-action/init@2892aa5e19bbd11bc0cff5427e3b750a04d9e3c2"
    "github/codeql-action/analyze@2892aa5e19bbd11bc0cff5427e3b750a04d9e3c2"
    "github/codeql-action/upload-sarif@2892aa5e19bbd11bc0cff5427e3b750a04d9e3c2"
# Appended 2026-10-05 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "chromaui/action@a18e9f57b71eb05f941848c0b927aab2ee644e3e"
# Appended 2026-10-12 — actions/upload-artifact v7.0.2, SHA verified against the upstream v7 tag via the GitHub API (replaces the v4.6.2 pin whose Node-20 runtime is deprecated) — ADR-247
    "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9"
# Appended 2026-10-13 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "github/codeql-action/init@24c54180a607b1449ed407dd24f251e4e9147c8d"
    "github/codeql-action/analyze@24c54180a607b1449ed407dd24f251e4e9147c8d"
    "github/codeql-action/upload-sarif@24c54180a607b1449ed407dd24f251e4e9147c8d"
    "chromaui/action@38afd264ef2241136f12d039093c2724748bec08"
    "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333"
# Appended 2026-10-19 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "github/codeql-action/init@6f2ac81f5cd81fe351a197ba0b00d91d03cd2aee"
    "github/codeql-action/analyze@6f2ac81f5cd81fe351a197ba0b00d91d03cd2aee"
    "github/codeql-action/init@6f2ac81f5cd81fe351a197ba0b00d91d03cd2aee"
    "github/codeql-action/analyze@6f2ac81f5cd81fe351a197ba0b00d91d03cd2aee"
    "github/codeql-action/upload-sarif@6f2ac81f5cd81fe351a197ba0b00d91d03cd2aee"
    "ossf/scorecard-action@fa7117db83c52d787ae5a89f350999701505d78e"
    "github/codeql-action/upload-sarif@6f2ac81f5cd81fe351a197ba0b00d91d03cd2aee"
    "chromaui/action@e50abd573c8a789526f165fec06137a7c21d7299"
# Appended 2026-10-26 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "github/codeql-action/init@9b3254085494b55a0f7c4c2b3d2d52cc712ce370"
    "github/codeql-action/analyze@9b3254085494b55a0f7c4c2b3d2d52cc712ce370"
    "github/codeql-action/init@9b3254085494b55a0f7c4c2b3d2d52cc712ce370"
    "github/codeql-action/analyze@9b3254085494b55a0f7c4c2b3d2d52cc712ce370"
    "github/codeql-action/upload-sarif@9b3254085494b55a0f7c4c2b3d2d52cc712ce370"
    "github/codeql-action/upload-sarif@9b3254085494b55a0f7c4c2b3d2d52cc712ce370"
    "chromaui/action@5bcadb5104b09e360e210c54f95a7437c2d82bab"
    "actions/setup-java@b843ebf9b913146b38da2eaa7aeddf76074ae1ad"
# Appended 2026-11-02 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "chromaui/action@f305ef908327aee3b80b0e6b3bbb60a742eaa049"
# Appended 2026-11-09 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "actions/setup-java@77dd5b2ce225ea11469928ac317850245a74ae78"
    "github/codeql-action/init@33d7b85da1a04171e211befe2c739303b9a4c066"
    "github/codeql-action/analyze@33d7b85da1a04171e211befe2c739303b9a4c066"
    "github/codeql-action/init@33d7b85da1a04171e211befe2c739303b9a4c066"
    "github/codeql-action/analyze@33d7b85da1a04171e211befe2c739303b9a4c066"
    "github/codeql-action/upload-sarif@33d7b85da1a04171e211befe2c739303b9a4c066"
    "sigstore/cosign-installer@756fe2d284c7292c4e9b62c8a28f1e5629c59532"
    "softprops/action-gh-release@8a0cd651e5b2365bd640854a3fa5dfc70e4875f3"
    "github/codeql-action/upload-sarif@33d7b85da1a04171e211befe2c739303b9a4c066"
    "chromaui/action@6ac4c49524e1b1358b8c593c5eea877604228268"
# Appended 2026-11-16 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "chromaui/action@2b75e3340bcec86b4ae38c6a10f14831114e8137"
# Appended 2026-11-23 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880"
    "ossf/scorecard-action@23f22cd43608bae7a1f1fa2603d7314dee9538a5"
    "chromaui/action@9cb4d65a86fe1c4c67a76a8d90f35a51a118e55f"
# Appended 2026-11-30 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "slackapi/slack-github-action@0bc3581177d9a0f8d555e07689384b376528e8fa"
    "github/codeql-action/init@915412ff23e8b7659517e607487dbeae018f2934"
    "github/codeql-action/analyze@915412ff23e8b7659517e607487dbeae018f2934"
    "github/codeql-action/init@915412ff23e8b7659517e607487dbeae018f2934"
    "github/codeql-action/analyze@915412ff23e8b7659517e607487dbeae018f2934"
    "github/codeql-action/upload-sarif@915412ff23e8b7659517e607487dbeae018f2934"
    "sigstore/cosign-installer@881c63bd87e38389154debd8331404ce7ca8a3ab"
    "github/codeql-action/upload-sarif@915412ff23e8b7659517e607487dbeae018f2934"
    "chromaui/action@0a7067e5ffc663a631b14db505d8a94b26e1bf2f"
# Appended 2026-11-28 — actions/dependency-review-action v5.0.1, SHA verified against the upstream v5.0.1 tag via the GitHub API (ADR-247)
    "actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec"
# Appended 2026-12-07 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "chromaui/action@2f0d984e54aea2fabf88b41e3e0da424af44ede6"
    # v3.0.5 verified against the upstream annotated tag (ADR-247)
    "softprops/action-gh-release@88b783939ccdbabad21b9a37510aed7fad5f2e60"
# Appended 2026-12-08 by scripts/allowlist-dependabot-shas.sh — verified against upstream v7.2.0 release tag (ADR-247)
    "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce"
# Appended 2026-12-14 — verified lightweight upstream refs/tags/13.8.0 resolving to this commit (ADR-247)
    "treosh/lighthouse-ci-action@f7e634c1119b73c70851271c2182a2be93d762a1"
    # Appended 2026-12-14 — verified upstream v4.39.6 annotated tag (ADR-247)
    "github/codeql-action/init@819595899d1cfe1cc8699600736abce75d59edb3"
    "github/codeql-action/analyze@819595899d1cfe1cc8699600736abce75d59edb3"
    "github/codeql-action/upload-sarif@819595899d1cfe1cc8699600736abce75d59edb3"
    # Appended 2026-12-14 — verified upstream v18.19.1 annotated tag (ADR-247)
    "chromaui/action@eebcb78905f6b78acdca530daa021bce5502cb90"
    # Appended 2026-12-21 — verified upstream annotated tag v19.0.1 resolves to this commit (ADR-247).
    "chromaui/action@9aca33c55a08693ae01e4242ffb6b4c9dea27cbd"
# Appended 2026-12-22 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "github/codeql-action/init@536ab0cf61cdc964bbc218ac93b5274e7c297b2c"
    "github/codeql-action/analyze@536ab0cf61cdc964bbc218ac93b5274e7c297b2c"
    "github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c"
    "softprops/action-gh-release@76df9a0d4636bcedaa4271df5a97749b18adabf5"
# Appended 2026-12-28 by scripts/allowlist-dependabot-shas.sh — verified against upstream annotated tags (ADR-247)
    "codecov/codecov-action@84b928902c8a96b3233d9019a0c1384c2a593d32"
    "treosh/lighthouse-ci-action@f7fbad214a576787230bb9581f4137bc3cbef008"
    "treosh/lighthouse-ci-action@f7fbad214a576787230bb9581f4137bc3cbef008"
    "softprops/action-gh-release@4b16ca36ffa01f3b44351ceb81325d21f48602d5"
    "chromaui/action@b89b03bdfe16d94ac5117dde8d322d02d278d9ff"
)

# Function to check if an action@sha is allowed
# Usage: is_allowed_sha "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683"
is_allowed_sha() {
    local action_with_sha="$1"
    for allowed in "${ALLOWED_SHAS[@]}"; do
        if [[ "$action_with_sha" == "$allowed" ]]; then
            return 0
        fi
    done
    return 1
}

# If executed directly, list allowed SHAs
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    printf "Allowed GitHub Action SHAs:\n"
    for sha in "${ALLOWED_SHAS[@]}"; do
        printf "  - %s\n" "$sha"
    done
fi
