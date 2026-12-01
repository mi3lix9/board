# Keep execution receipts separate from intent

**Applies when:** recording runs or claiming success.

Record the actual outcome with its source context. Do not infer execution from configuration, timestamps, or a requested action.

**Why:** Intent does not prove that the handler ran or storage accepted the result.

**Example:** Board events name their actor, and `consumer.advanced` records a delivery cursor only after the attempt settles.

**Held by:** Review.
