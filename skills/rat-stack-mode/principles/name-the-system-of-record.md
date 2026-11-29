# Name the system of record before writing code

**Applies when:** adding stores, caches, aggregates, or nightly reports.

Name one authority per fact, its writer, and each derived copy. Give read models a rebuild path and choose bounded queries or stored aggregates from measured load.

**Why:** A derived view cannot safely become a second authority.

**Example:** The board event log is the authority; the UI view model and Postgres projections derive from it.

**Held by:** `uncomplect`, Two authorities; review for read-model rebuild and freshness.
