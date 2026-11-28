# E2E harness

- Run only via `bun run e2e`: builds `VITE_LOTUS_E2E=1` dist + `--features webdriver` binary under `.cache/e2e/`, then `wdio.conf.ts`.
- `wdio.conf.ts` creates a fresh temp run root (`app-data/`, `config.yaml`, token marker), starts `fake-google-calendar.ts` (Calendar/Drive/Gmail on one loopback origin), `vite preview`, and the binary with `--e2e-data-dir`/`--e2e-run-marker-token`.
- Binary exposes W3C WebDriver on 127.0.0.1:4445; `src-tauri/src/e2e_support.rs` validates the run root and serves `e2e_*` seed/status commands.
- Specs (`*.e2e.ts`) reset state through fake-server `/__e2e__/*` control routes and `e2e_seed_runtime`; never touch real Google or user AppData.
- `helpers.ts` holds env accessors and `webdriverAppEnvironment`; `wdio-config.test.ts` unit-tests it under Vitest.

| File                      | Purpose                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `drive-invoices.e2e.ts`   | Verifies desktop Drive journeys, reserved-number gaps and explicit import availability; refresh preserves unmanaged PDFs. See change: review-cleanup, review-followup, release-0.11. |
| `fake-google-calendar.ts` | Emulates Calendar/Drive/Gmail; Drive creates use v3, edits use v2; omits unused v3 edits and trash. See change: review-cleanup.                                                      |
