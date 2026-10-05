# src/hooks

| File                          | Purpose                                                                                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useConfig.ts`                | Exports `useConfig`; retains editor drafts and original Drive revision; validates saves; exposes errors. See change: invoice-config-correctness.                                                                          |
| `useDriveFolderController.ts` | Exports `useDriveFolderController`; shares `invoiceSourceSignature`; exposes real opening/dialog/root state. See change: redundancy-cleanup.                                                                              |
| `useDriveInvoices.ts`         | Exports `useDriveInvoices`; shares `invoiceSourceSignature`; saves retain draft revisions; forward identity guard to store write. See change: invoice-config-correctness, redundancy-cleanup, config-save-identity-guard. |
