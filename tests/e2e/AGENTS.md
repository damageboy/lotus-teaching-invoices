# E2E harness

| File                    | Purpose                                                                                                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helpers.ts`            | Isolated run lifecycle, global lock, cache target paths, binary staging, immutable runtime artifacts; `e2eBuildTargetDir`, `stageCachedE2eBinary`; cache survives run cleanup. See change: test-overhead. |
| `lifecycle-runner.ts`   | Production boundary or application E2E entrypoint; global lock spans persistent Cargo build and run-local binary snapshot; production/WebDriver caches separate. See change: test-overhead.               |
| `lifecycle-selftest.ts` | Runtime lifecycle regressions; crash recovery, ownership, cleanup, persistent cache reuse; fake binaries stay run-local. See change: test-overhead.                                                       |
| `wdio-config.test.ts`   | Application environment and runtime gate selection regressions; unit excludes bundle/APK integration, full E2E retains every gate. See change: test-overhead.                                             |
