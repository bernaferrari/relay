# Temporary exceptions for imported E2E cases

A project can keep reviewed exceptions in `relay.quarantine.json` beside its E2E configuration. Omit the file or use an empty `entries` array when no case needs quarantine. Keep running the affected tests so failures and recoveries remain visible.

```json
{
  "version": 1,
  "entries": [
    {
      "caseId": "replace-with-inventory-id",
      "owner": "team-desktop",
      "reason": "QA-218",
      "expiresAt": 1798761600000
    }
  ]
}
```

Replace the example ID with one exact case ID from the current project inventory. Use a distinct entry per case. The team uses its lowercase `team-` alias of up to 48 characters. The reason is an uppercase issue code, such as `QA-218`. Keep people’s names, email addresses, URLs and private notes in the issue tracker.

Set `expiresAt` to Unix time in milliseconds, at most 30 days from review. The example date is fixed and may already have passed. Only `expiresAt > now` is active. Expired entries stay visible for history. Remove stale IDs when a test is retired or replaced.

Use a regular UTF-8 file of at most 128 KiB and up to 256 entries. Relay rejects symlinks, unknown or duplicate IDs, patterns, invalid expiry, unsupported fields and malformed data. Review each policy change alongside the test changes.
