# Lotus Teaching Invoices

Lotus reads teaching lessons from Google Calendar, calculates studio rates, and
creates PDF invoices. The Tauri app supports macOS and Android. Google Drive
stores the shared configuration and finalized invoices; Gmail drafts attach
verified invoice PDFs.

Download macOS installers and Android release APKs from
[GitHub Releases](https://github.com/damageboy/lotus-teaching-invoices/releases).

```bash
bun install
bun run dev       # macOS app
bun run test      # unit tests
bun run build     # macOS bundle
```

- [Onboarding and recovery](docs/onboarding.md)
- [Architecture and storage](docs/architecture.md)
- [Development, Google clients, and releases](docs/development.md)

For historical PDFs already in the Drive `Final` folder, use **Import…** on each
**Not imported** invoice and confirm. Import preserves the PDF, filename, number,
and allocation counter. The row becomes **Historical**, with freshness unknown;
Open PDF and Draft Email use the original bytes. Draft Email needs a configured
studio email address. Historical invoices cannot be re-finalized. When Calendar
data is available, their rows retain the current class count and computed amount;
these calculations may differ from the original PDF. Duplicate or malformed
files must be resolved before import; old Calendar data is not required.

The retained CLI entry point returns `NOT_SUPPORTED`; use the app for Calendar
access and invoice generation.
