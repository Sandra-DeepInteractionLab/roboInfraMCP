# Proposed future change

[README](../README.md) · [Architecture](architecture.md) · [v0.1 implementation scope](implementation-scope.md)

These ideas have no release assigned. The architecture and scope describe the local MCP server and the checks required for its first release.

| Need | Candidate change | Evidence to collect first |
| --- | --- | --- |
| Assess red-on-blue stacking | Add movable cubes to a separate MuJoCo test scene. Keep simulator ground truth outside the agent’s observations and compare it with the harness verdict. | Cases with successful placement, a fallen cube and an obstructed view. Validate that fresh observations can resolve an ambiguous outcome. |
| Resolve ambiguous observations | Connect an existing perception provider through a documented measurement interface. | Identify the missing measurement, its frame and the uncertainty needed for a decision. |
| Coordinate two arms | Evaluate RUA’s named-arm jobs and per-arm revisions. | A task requiring synchronized actions and a test for partial failure. |
