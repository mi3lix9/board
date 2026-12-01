# Write each fact once

**Applies when:** copying facts across stores or maintaining a read model.

Write the authoritative fact once. Derive other copies from committed data with replay and rebuild, not two independent request writes.

**Why:** Partial failure can leave independently written copies inconsistent.

**Example:** The board writes one ordered event log; the UI view model and Postgres projections fold from it and never take a second write.

**Held by:** Review for cross-store duplication.
