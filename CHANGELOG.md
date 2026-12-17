# v0.1 Changelog

Branch `skills` · [Implementation scope](docs/implementation-scope.md) · [Architecture](docs/architecture.md) · [Primitives](docs/primitives.md)

- **Available now** — Local stdio MCP serves target status, camera discovery and observation, dual-camera telemetry, pose preview, and job execution and recovery tools for one configured RUA target. The [simulator launcher](README.md#start-local-rua-and-mujoco-on-macos) starts cube-free, with an optional movable red cube.
- **Changed on this branch** — The four RUA SDK tools use native schemas, responses and execution through one shared session. `cancel_run` was removed. The five helpers include direct arm status and raw run inspection. Keep operator access to native `stop` independent of the sequential model loop. The prior observation binding and run journal were removed.
- **Known limitations** — Self-hosted loopback only. Telemetry requires two configured cameras and the caller controls cadence. The native tool surface does not publish active run IDs while waiting. The current RobHarness build expects the older MCP contract. Physical SO-101 acceptance remains pending.
- **Potential issues** — Real camera timestamps, controller feedback, and interruption behavior still need confirmation on the physical deployment.
- **Verified** — Branch verification is recorded under [N1 through N4](docs/implementation-scope.md#verification). At `31b5049`, a read-only MuJoCo run returned 199 samples across 200 scheduled ticks. The N4 default-scene MuJoCo smoke verified native execution, history, run and trace inspection, and a second client stopping motion while the first waited. See the [acceptance record](docs/implementation-scope.md#acceptance-and-evidence).
