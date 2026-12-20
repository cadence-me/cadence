# Export, import, and restore

Open **Settings → Account and data** on web or Mac. Choose **Export data**
to save a file, **Import data** to add or merge records, or **Restore data**
to replace records from a trusted file. Only BehaviorLog files work for import
and restore. They cover tracking data, not the entire account.

## Choose export options

Open **Export data**. Cadence starts with **BehaviorLog** and **All time**.
Open **Export options** to choose 7, 30 or 90 days instead. Select **Include
archived behaviors** if you need their records. Notes and time tracking start
off. Notes can contain private text. Exact timestamps can reveal activity patterns.

Your next download uses the options you select, even if you collapse the options.
Changing an option leaves your records untouched. Reloading Settings resets the options.
Use Tab to move between controls, arrow keys to choose a range and Space to toggle a checkbox.

## Download structured data

Choose a file format, review the options and select **Download**.

- **BehaviorLog (.behaviorlog.zip)** contains tracking records, status events,
  history and CSV views. Choose it for import or restore.
- **CSV (.csv)** contains Occurrence snapshots for spreadsheets. Cadence
  escapes potential spreadsheet formulas with an apostrophe.
- **App JSON (.json)** includes categories, Behaviors, saved locations,
  Occurrences and status events. Cadence cannot restore this file.
- **JSONL (.jsonl)** provides one current record per line for scripts.

BehaviorLog and App JSON include earlier titles, descriptions, schedules
and reminder settings, even with notes off. CSV and JSONL omit definition
history. Use the status events in BehaviorLog or App JSON to review corrections.
Files exclude Calendar credentials, connections and external events.

Check the saved file before deleting or replacing records. Store it securely.
On the web, check the browser download manager. If your session expired, sign
in and select your options again. Cadence allows six downloads per account
per minute. Wait for the retry interval if you reach that limit. On Mac,
choose a destination in the save dialog. Cancel leaves no file.

## Import a BehaviorLog bundle

**Prerequisites:** You are signed in and have a `.behaviorlog.zip` bundle.
Create an export first if you need a rollback reference. Import is for supported
create or merge behavior-data actions, not a full account restore. Cadence's
bundle limit is **3 MiB**; the file picker workflow and server both enforce it.
On the web, select **Convert Cadence desktop reminders to browser reminders**
when importing a desktop export. The choice also appears in Restore. Preview
again after changing it. Cadence converts only explicitly marked native reminder
rules. Browser notification permission is still required. Configuration history
and passive delivery observations stay unchanged.

Cadence also limits entries, expanded bytes and compression ratio.

1. In **Import data**, choose a file in
   **Upload .behaviorlog.zip**.
2. Choose **Preview import**.
3. Review the dry-run counts, errors, warnings, Privacy section, fingerprints,
   conflicts, merge actions, imported Note handling, and passive intervention
   handling. A valid safe preview exposes supported apply forms; an unsafe
   preview does not.
4. Choose the appropriate form:
   - **Create-only** with **Apply create-only import** creates supported missing
     records without mapping onto existing records.
   - **Approved merge** with **Apply approved merge** applies only the
     supported create, map, and skip actions in the accepted merge preview.
5. In that form, select **I reviewed this exact preview.**
6. If shown, also select
   **I reviewed high or restricted note sensitivity warnings.**
7. Activate the apply action and read the result.

**Result and persistence:** Preview parses and validates the bundle, compares
current owned data, persists a preview-run ledger entry and the exact archive's
SHA-256 fingerprint, and does not write product records. Apply transports the
archive once, recomputes its raw fingerprint, re-parses it, and rechecks the
exact accepted preview, bundle, local-data, and combined fingerprints before it
writes only supported
owner-scoped records and records the applied run and mappings. Passive imported
intervention history does not schedule or send reminders. Safe non-AI imported
Notes may fill an empty matched Occurrence Note or remain passive imported Note
records according to the preview.

**Recovery or undo:** A missing, invalid, unsupported, or unsafe bundle shows
errors and no usable apply path. If local data or the bundle changes after
preview, apply is refused; run **Preview import** again and review the new exact
plan. A failed apply must not silently recompute a different plan or leave a
partial Behavior graph. Import has no general one-click undo, so retain a
pre-import export and use deliberate edits or a separately previewed restore if
recovery is necessary.

**Privacy and safety:** The exact-preview checkbox is a required gate, not an
informational preference. High or restricted Note data requires the separate
sensitivity acknowledgement. Raw push endpoints, subscription keys, provider
secrets, and similar transport details are dropped or redacted rather than
made operational. Cadence replays supported definition history. Only the current schedule becomes active.

**Keyboard and mobile:** File selection opens a browser-owned picker. After it
returns, use Tab to **Preview import**, then review content in document order
before reaching the acknowledgement checkboxes and apply action. Disabled
apply actions remain unavailable until the preview supports that mode. At high
zoom, large action and conflict lists may require vertical scrolling.

## Restore from a trusted BehaviorLog bundle

**Prerequisites:** Use only a trusted `.behaviorlog.zip` bundle. First create or
download a fresh backup of the current account. Restore is destructive and can
replace, archive, or delete records represented by the accepted plan. The same
3 MiB bundle limit and archive-safety limits described for Import apply here.
Preview and Apply both refuse a larger file with **This file is larger than the
3 MiB limit for BehaviorLog bundles.**

1. In **Restore data**, choose a file in
   **Upload trusted .behaviorlog.zip**.
2. Choose **Preview restore**.
3. Before continuing, review:
   - **Restore preview** counts for **Create**, **Replace**, **Archive**,
     **Delete**, **Keep**, and **Skip**.
   - the number of destructive actions, sensitive Notes, and redacted fields;
   - bundle, local-data, and preview fingerprints;
   - restore boundaries, status-history policy, and every listed restore
     action.
4. Confirm that there are no validation errors, skipped actions, or unsupported
   actions. Otherwise **Apply restore** remains unavailable.
5. In the apply form, select
   **I created or downloaded a fresh backup before restoring.**
6. If shown, select
   **I reviewed high or restricted note sensitivity warnings.**
7. In **Type RESTORE**, enter `RESTORE` exactly.
8. Choose **Apply restore** and wait for the final result.

**Result and persistence:** Preview writes only its ledger entry and comparison
evidence; it does not create, update, archive, delete, schedule, send, or cancel
product records or reminders. Apply transports the archive once, verifies its
raw SHA-256 against the accepted preview, re-parses it, and revalidates the
exact accepted preview and stale-row preconditions before performing the
accepted product writes,
definition-history changes, provenance, and applied ledger work atomically. It
does not call browser push, email, or other notification providers.

**Recovery or undo:** If local data changes after preview, if the bundle or
fingerprints differ, or if a required gate is missing, apply is refused without
silently substituting a new plan. Run a new preview and review it from the
start. A database error rolls back the destructive transaction rather than
keeping partial product writes. After a successful restore, there is no
one-click undo; recovery requires another deliberate restore from the fresh
backup or manual changes.

**Privacy and safety:** **Apply restore** is destructive. The backup
acknowledgement and typed `RESTORE` are mandatory safeguards. BehaviorLog is
behavior-data portability, not a full account image: it does not restore the
Google identity, profile email, browser permissions, push subscriptions,
provider accounts, Google Calendar connection or cache, secrets, or external
provider state. JSONL and
`data/status_events.jsonl` are authoritative; CSV files do not drive restore
decisions, and Unresolved is never converted to Not Completed.

**Keyboard and mobile:** The browser owns the file picker. Review the complete
preview with headings or landmark navigation, then use Space on acknowledgements,
type the case-sensitive confirmation, and activate **Apply restore**. Disabled
controls communicate unavailable state beyond color. On mobile or at 200%
zoom, action inventories are long; reach the end before confirming.
