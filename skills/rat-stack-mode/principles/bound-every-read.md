# Bound every read and inspect its access path

**Applies when:** listing, querying, exporting, or rebuilding data.

Name the key, index, row budget, and pagination rule for each read. A result LIMIT bounds output, not necessarily scanned work; inspect the query plan too.

**Why:** A small answer can still require a costly full-table scan.

**Example:** `board_wait` long-polls for at most 25 s, and event feeds page by cursor.

**Held by:** Review, including query-plan budgets.
