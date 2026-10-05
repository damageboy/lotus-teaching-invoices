# Onboarding and recovery

## First device

Use the macOS or Android app and the Google account that owns or can edit the
invoice tree. The setup wizard is Drive-first: choose the invoice folder, then
choose/validate the teaching Calendar. `Set up later` dismisses the wizard for
the current session; connections remain available in Rates & Config.

1. Choose **Pick Drive folder…** and grant Google Drive access when requested.
2. Select an accessible My Drive or Shared Drive folder, or create one.
3. Review the staged `Final` scan. Resolve duplicate/malformed invoice entries
   and blocking conflicts before confirming the folder.
4. For a new configuration, pick a Calendar. Lotus validates Calendar access
   before committing `lotus-invoices-config.yaml` and the device pointer.
5. Set teacher/bank details and studio names, addresses, email, colors, and rates
   in Rates & Config. The initial configuration contains example Yogibar rates;
   replace them with your own.

Selecting a folder stages it; it does not immediately activate a new cloud
configuration. For an existing configuration, Lotus presents the root/Calendar
and asks **Use this configuration**. Confirm it explicitly, even when only one
candidate exists. A successful selection saves that config's Drive file ID
locally. Existing cloud teacher/studio settings are then loaded.

Setup is ready only with Drive authorization, a validated root/catalog snapshot,
and an accessible selected Calendar. Missing access or transient network failure
is shown as incomplete/unavailable; retry the corresponding connection. An
existing Calendar ID is validated each authorization/session context rather than
being assumed usable because it was saved previously.

## Later devices and pointer recovery

Every device has its own `drive-config-pointer.json`; selecting a config on one
device does not write another device's pointer. All devices selecting the same
Drive file share its configuration and final PDFs.

| Local state                                              | Behavior                                                               |
| -------------------------------------------------------- | ---------------------------------------------------------------------- |
| Valid pointer and accessible cloud file                  | Load that exact file ID and derive the root from its parent            |
| Pointer absent                                           | Discover accessible marked configurations; ask for confirmation        |
| Invalid pointer                                          | Preserve its raw value while presenting recovery candidates            |
| Pointed file missing/invalid or permanently inaccessible | Discover candidates and require a new explicit selection               |
| Transient network/authorization failure                  | Show retry/authorization action; do not silently choose another config |
| Multiple candidates                                      | Choose the intended root/Calendar explicitly                           |
| No usable candidates                                     | Choose another folder or create a new configuration                    |

Recovery revalidates the selected config and root before installing its pointer.
Pointer installation compares against the prior raw value; a concurrent local
selection change reports a conflict instead of overwriting it. Invalid/rejected
cloud files are shown as recovery issues rather than assumed safe.

Rates & Config can change the root later. Lotus stages/scans the destination,
then moves the selected cloud config file to that parent while retaining its ID.
Existing PDFs are not automatically moved. Copy the required PDFs into the new
`Final` folder yourself and review its scan before activation.

## Legacy migration

A pre-Drive local `config.yaml` (in app data) seeds the first Drive config
draft: teacher, studios/rates, and Calendar (legacy `calendarUrl` can supply the
Calendar ID; old `outputDir` is discarded; `lastInvoice` becomes the yearly
counter). Complete Drive setup and save to create `lotus-invoices-config.yaml`.
Once a cloud config is verified, the app removes the unchanged local YAML;
cleanup failure is reported separately. Back up the YAML first and verify
teacher, studios/rates, Calendar, root, and the next invoice number.

Desktop startup renames `gmail-tokens.json` to `google-tokens.json` byte-for-byte.
If both token files exist, startup blocks; resolve the duplicate rather than
letting either file win silently. Android has no Lotus refresh-token file.

Older local finalized PDFs require manual copy into the chosen root's `Final`
folder. Refresh the staged scan, resolve conflicts, then activate. Lotus does not
automatically upload, move, or delete these local files; active final-invoice
operations use Drive.

## Optional Calendar editing

Reading lessons requires Calendar read access. Editing events requests
the separate `calendar.events` grant and a writable Calendar role. The prompt can
be dismissed; its local preference is tied to the authorization version.
Use Allow calendar editing in Settings / Rates & Config to reopen it later.
Unsupported event descriptions require explicit overwrite confirmation, and
recurring edits require the relevant recurrence scope. A Gmail draft remains a
draft for review in Gmail; it does not send the invoice automatically.

See [architecture](architecture.md) for storage ownership and
[development](development.md) for Google client setup.
