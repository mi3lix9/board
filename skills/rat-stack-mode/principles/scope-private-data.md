# Keep private data scoped at boundaries

**Applies when:** handling identities, credentials, logs, or analytics.

Carry only the data the next boundary needs. Redact credentials and remove sensitive fields before capture or publication.

**Why:** Logs and derived data can outlive the request that exposed them.

**Example:** Webhook registrations, attachment uploads and inbound payloads are private log events, hidden from feeds.

**Held by:** `Redacted`; the webhook delivery tests in `apps/server/test`.
