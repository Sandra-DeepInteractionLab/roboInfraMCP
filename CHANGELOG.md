# v0.1 Changelog

Branch `main` · [Implementation scope](docs/implementation-scope.md) · [Architecture](docs/architecture.md) · [Primitives](docs/primitives.md)

- **Available now** — Local stdio MCP serves target status, camera discovery and observation, pose preview, and job admission and lifecycle tools for one configured RUA target.
- **Changed on this branch** — Added the RUA SDK adapter, target checks, and run journal. Hardened dispatch, feedback validation, durable trace recovery, and cross-process interruption after [independent QA](docs/implementation-scope.md#independent-qa).
- **Known limitations** — Self-hosted loopback only. Exclusive journal locks can block run-specific cancellation. Target-verified stop remains available. Extended write contention can require [manual recovery](README.md#recover-a-pending-run). Physical SO-101 acceptance remains pending.
- **Potential issues** — Real camera timestamps, controller feedback, and interruption behavior still need confirmation on the physical deployment.
- **Verified** — At `3b5016a`, typecheck, 32 tests, the MuJoCo smoke on both Node versions, and independent QA of the exclusive-lock response passed. Independent QA confirmed the 11 prior fixes at `fc8cd84`. See the [acceptance record](docs/implementation-scope.md#acceptance-and-evidence) for details.
