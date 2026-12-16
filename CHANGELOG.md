# v0.1 Changelog

Branch `observation` · [Implementation scope](docs/implementation-scope.md) · [Architecture](docs/architecture.md) · [Primitives](docs/primitives.md)

- **Available now** — Local stdio MCP serves target status, camera discovery and observation, dual-camera telemetry, pose preview, and job admission and lifecycle tools for one configured RUA target. The [simulator launcher](README.md#start-local-rua-and-mujoco-on-macos) starts cube-free, with an optional movable red cube.
- **Changed on this branch** — Added [read-only telemetry](docs/architecture.md#read-only-telemetry) for two configured cameras, measured arm feedback, and controller status. The launcher uses a calibrated startup pose until the first powered target and adds the red cube only via `--with-cube`.
- **Known limitations** — Self-hosted loopback only. Exclusive journal locks can block run-specific cancellation. Target-verified stop remains available. Extended write contention can require [manual recovery](README.md#recover-a-pending-run). Telemetry requires two configured cameras. Its refresh cadence depends on the caller. The 50 mm startup motion follow-ups and physical SO-101 acceptance remain pending.
- **Potential issues** — Real camera timestamps, controller feedback, and interruption behavior still need confirmation on the physical deployment.
- **Verified** — Typecheck and 43 offline tests passed at `058b8f3`. At `31b5049`, a read-only MuJoCo run returned 199 samples across 200 scheduled ticks. Earlier MuJoCo smoke and independent QA cover the existing motion paths. See the [acceptance record](docs/implementation-scope.md#acceptance-and-evidence).
