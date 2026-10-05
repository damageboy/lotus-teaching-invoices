# src

| File       | Purpose                                                                                                                                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `App.tsx`  | Composes hooks; Drive hook precedes `useConfig`; renders desktop/mobile shells; Settings reopens optional Calendar authorization. See change: hook-simplification, review-fixes. |
| `main.tsx` | Mounts `App`; installs e2e bridge, Rust log listener and Cmd+/-/0 zoom once at startup. See change: hook-simplification.                                                         |
