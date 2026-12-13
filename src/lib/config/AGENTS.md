# Configuration

| File           | Purpose                                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaults.ts`  | Exports `DEFAULT_CONFIG` with empty yearly counters.                                                                                                                                |
| `rateTiers.ts` | `getRateTierValidation` checks contiguous student ranges and positive rates.                                                                                                        |
| `schema.ts`    | `parseConfigYaml` and `serializeConfigYaml` validate `PendingInvoices` against yearly counters. `validateConfig` accepts editable config only. See change: invoice-key-reservation. |
