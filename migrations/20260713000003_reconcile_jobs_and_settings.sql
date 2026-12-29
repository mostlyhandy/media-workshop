-- The initial jobs CHECK constraint predates the SDH cleanup job.
-- Rebuild the table so the database accepts exactly the canonical JobType set.
CREATE TABLE jobs_reconciled (
    id TEXT PRIMARY KEY NOT NULL,
    job_type TEXT NOT NULL CHECK(job_type IN (
        'extract',
        'ocr',
        'embed',
        'sync',
        'quality_check',
        'sdh_cleanup',
        'convert'
    )),
    status TEXT NOT NULL CHECK(status IN (
        'pending',
        'running',
        'completed',
        'failed',
        'cancelled'
    )) DEFAULT 'pending',
    input_path TEXT NOT NULL,
    output_path TEXT,
    progress REAL NOT NULL DEFAULT 0.0 CHECK(progress >= 0.0 AND progress <= 100.0),
    error TEXT,
    params_json TEXT NOT NULL,
    state_json TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT,
    queued_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    heartbeat_at TEXT,
    attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0 AND attempt <= 4294967295),
    run_id TEXT,
    cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0, 1)),
    result_json TEXT,
    parent_job_id TEXT,
    CHECK(state_json IS NULL OR (
        job_type = 'ocr' AND status IN ('pending', 'running', 'failed', 'cancelled')
    )),
    CHECK(
        (
            status = 'pending'
            AND started_at IS NULL
            AND heartbeat_at IS NULL
            AND completed_at IS NULL
            AND run_id IS NULL
            AND cancel_requested = 0
            AND error IS NULL
            AND result_json IS NULL
        ) OR (
            status = 'running'
            AND started_at IS NOT NULL
            AND heartbeat_at IS NOT NULL
            AND completed_at IS NULL
            AND attempt > 0
            AND run_id IS NOT NULL
            AND length(trim(run_id)) > 0
            AND cancel_requested = 0
            AND error IS NULL
            AND result_json IS NULL
        ) OR (
            status = 'completed'
            AND progress = 100.0
            AND started_at IS NOT NULL
            AND heartbeat_at IS NULL
            AND completed_at IS NOT NULL
            AND attempt > 0
            AND run_id IS NOT NULL
            AND length(trim(run_id)) > 0
            AND cancel_requested = 0
            AND error IS NULL
            AND state_json IS NULL
        ) OR (
            status = 'failed'
            AND started_at IS NOT NULL
            AND heartbeat_at IS NULL
            AND completed_at IS NOT NULL
            AND attempt > 0
            AND run_id IS NOT NULL
            AND length(trim(run_id)) > 0
            AND cancel_requested = 0
            AND error IS NOT NULL
            AND length(trim(error)) > 0
            AND result_json IS NULL
        ) OR (
            status = 'cancelled'
            AND heartbeat_at IS NULL
            AND completed_at IS NOT NULL
            AND cancel_requested = 1
            AND error IS NULL
            AND result_json IS NULL
            AND (
                (started_at IS NULL AND run_id IS NULL)
                OR (
                    started_at IS NOT NULL
                    AND attempt > 0
                    AND run_id IS NOT NULL
                    AND length(trim(run_id)) > 0
                )
            )
        )
    )
);

INSERT INTO jobs_reconciled (
    id,
    job_type,
    status,
    input_path,
    output_path,
    progress,
    error,
    params_json,
    state_json,
    created_at,
    started_at,
    completed_at,
    queued_at,
    updated_at,
    heartbeat_at,
    attempt,
    run_id,
    cancel_requested,
    result_json,
    parent_job_id
)
SELECT
    id,
    job_type,
    status,
    input_path,
    output_path,
    progress,
    error,
    params_json,
    state_json,
    created_at,
    started_at,
    completed_at,
    COALESCE(queued_at, created_at),
    COALESCE(updated_at, completed_at, started_at, created_at),
    heartbeat_at,
    attempt,
    run_id,
    cancel_requested,
    result_json,
    parent_job_id
FROM jobs;

DROP TABLE jobs;
ALTER TABLE jobs_reconciled RENAME TO jobs;

CREATE INDEX idx_jobs_status ON jobs(status);
CREATE INDEX idx_jobs_type ON jobs(job_type);
CREATE INDEX idx_jobs_resumable
    ON jobs(status, state_json)
    WHERE status = 'failed' AND state_json IS NOT NULL;
CREATE INDEX idx_jobs_created_at ON jobs(created_at DESC);
CREATE INDEX idx_jobs_parent_job_id
    ON jobs(parent_job_id)
    WHERE parent_job_id IS NOT NULL;
CREATE INDEX idx_jobs_queued_at ON jobs(queued_at);
CREATE INDEX idx_jobs_heartbeat
    ON jobs(status, heartbeat_at)
    WHERE status = 'running';
CREATE INDEX idx_jobs_run_id
    ON jobs(run_id)
    WHERE run_id IS NOT NULL;

-- AppSettings is persisted as one typed JSON document under app_settings.
-- These seed rows came from the retired flat settings model and have no reader.
DELETE FROM settings
WHERE key IN (
    'ui.theme',
    'ui.completion_sound',
    'files.conflict_mode',
    'files.naming_template',
    'ocr.language',
    'ocr.preprocessing_enabled',
    'paths.last_input_dir',
    'paths.last_output_dir',
    'paths.preset_locations'
);
