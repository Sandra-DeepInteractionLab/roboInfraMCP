# v0.1 Changelog

Branch `skills` · [Implementation scope](docs/implementation-scope.md) · [Architecture](docs/architecture.md) · [Primitives](docs/primitives.md)

- **Available now** — Local stdio MCP serves target status, camera discovery and observation, dual-camera telemetry, pose preview, and job execution and recovery tools for one configured RUA target. The [simulator launcher](README.md#start-local-rua-and-mujoco-on-macos) starts cube-free, with an optional movable red cube.
- **Changed on this branch** — `run_job` uses the RUA SDK argument schema. MCP uses the last eligible explicit observation or the preflight arm revision and preserves RUA's revision check. The single-use observation ID and its 30-second expiry were removed. `run_job` now waits for the RUA execution outcome. Inspection is available for recovery.
- **Known limitations** — Self-hosted loopback only. Exclusive journal locks can block run-specific cancellation. Target-verified stop remains available. Extended write contention can require [manual recovery](README.md#recover-a-pending-run). Telemetry requires two configured cameras. Its refresh cadence depends on the caller. The current RobHarness build expects the old observation ID and needs a separate update. Physical SO-101 acceptance remains pending.
- **Potential issues** — Real camera timestamps, controller feedback, and interruption behavior still need confirmation on the physical deployment.
- **Verified** — Branch verification is recorded under [N1 and N2](docs/implementation-scope.md#verification). At `31b5049`, a read-only MuJoCo run returned 199 samples across 200 scheduled ticks. Earlier MuJoCo smoke and independent QA cover the existing motion paths. See the [acceptance record](docs/implementation-scope.md#acceptance-and-evidence).
