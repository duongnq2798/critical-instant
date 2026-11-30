# Contributing

1. Node ≥ 22.18 and pnpm. `pnpm install`.
2. `pnpm typecheck && pnpm test` must pass. Web: `pnpm build:web`.
3. Node code uses erasable TypeScript only (no enums, namespaces or parameter properties) because it runs without a build step.
4. Any new analysis rule must return evidence windows, a confidence with a rationale, and next steps, and must have a test.
5. Never present synthetic data as captured telemetry.
