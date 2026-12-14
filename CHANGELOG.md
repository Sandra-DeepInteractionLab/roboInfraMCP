# v0.1 Changelog

Branch `main` · [Implementation scope](docs/implementation-scope.md) · [Architecture](docs/architecture.md) · [Primitives](docs/primitives.md)

- **Available now** — Local stdio MCP serves target status, camera discovery and observation, pose preview, and job admission and lifecycle tools for one configured RUA target.
- **Changed on this branch** — Added the RUA SDK adapter, target checks, and local run journal.
- **Known limitations** — Self-hosted loopback only. Physical SO-101 operation requires independent operator enablement and awaits acceptance.
- **Potential issues** — Real camera timestamps, controller feedback, and interruption behavior still need confirmation on the physical deployment.
- **Verified** — Clean install, typecheck, 12 offline tests, and the full MuJoCo smoke passed. The production dependency audit reported zero known findings. The [acceptance record](docs/implementation-scope.md#acceptance-and-evidence) includes completed motion, cancellation and stop evidence.
