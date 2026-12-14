# v0.1 Changelog

Branch `main` · [Implementation scope](docs/implementation-scope.md) · [Architecture](docs/architecture.md) · [Primitives](docs/primitives.md)

- **Available now** — Local stdio MCP serves target status, camera discovery and observation, pose preview, and job admission and lifecycle tools for one configured RUA target.
- **Changed on this branch** — Added the RUA SDK adapter, target checks, and run journal. Hardened dispatch, feedback validation, durable trace recovery, and cross-process interruption after [independent QA](docs/implementation-scope.md#independent-qa). Consolidated target checks and run resolution, and preserved peer notification warnings when interruption replies are lost.
- **Known limitations** — Self-hosted loopback only. Exclusive journal locks can block run-specific cancellation. Target-verified stop remains available. Extended write contention can require [manual recovery](README.md#recover-a-pending-run). Physical SO-101 acceptance remains pending.
- **Potential issues** — Real camera timestamps, controller feedback, and interruption behavior still need confirmation on the physical deployment.
- **Verified** — At `5553ab7`, typecheck, 38 tests, and the MuJoCo smoke passed on Node.js 22.22.2 and 25.8.1. Independent QA confirmed the warning fix and the profile and inspection refactor. A separate RobHarness check used scripted model and RUA responses to exercise all nine MCP tools before and after the changes. See the [acceptance record](docs/implementation-scope.md#acceptance-and-evidence) for details.
