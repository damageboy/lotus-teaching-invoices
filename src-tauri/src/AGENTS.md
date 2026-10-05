# Native source

| File                | Purpose                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `calendar_api.rs`   | Maps HTTP/calendar errors and bounded retries; removes test-only capability helper. See change: redundancy-cleanup.           |
| `calendar_edit.rs`  | Calendar edits validate identity and values; Unicode unsupported descriptions require confirmation. See change: native-fixes. |
| `calendar_store.rs` | Stores Calendar sync transactions; removes unused test-only single-row delete helper. See change: redundancy-cleanup.         |
