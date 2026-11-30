# Recorded investigations

Runs of `instant investigate` saved as JSON, served read-only by the API and shown in the web Investigate view as "Recorded run". Each file keeps the model id, date, token usage, every tool call, and the verdict the engine computed for each claim. `eval/` holds the ground-truth evaluation runs (synthetic traces); see `docs/evidence/INVESTIGATE_EVAL.md`.
