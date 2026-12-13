# src

| File       | Purpose                                                                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `App.tsx`  | Composes hooks; Drive precedes `useConfig`; Settings reopens Calendar authorization; both shells block Android updates during edits/Drive mutations. See change: hook-simplification, review-fixes, android-updater. |
| `main.tsx` | Mounts `App`; installs e2e bridge, Rust log listener and Cmd+/-/0 zoom once at startup. See change: hook-simplification.                                                                                             |
