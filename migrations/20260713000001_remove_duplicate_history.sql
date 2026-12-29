-- Workflow lifecycle, errors, inputs, outputs, and typed results are owned by jobs.
-- The old history table duplicated those facts through non-transactional writes
-- and could diverge from the canonical job row.
DROP TABLE IF EXISTS history;
