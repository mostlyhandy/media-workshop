-- NVC Subtitle Toolkit v2.0 - Initial Database Schema
-- Migration: 20250117000001_initial_schema
-- Description: Creates all core tables for video caching, job queue, subtitles, settings, and history

-- ============================================================================
-- Video Cache Table (Tier 2 FFprobe Caching)
-- ============================================================================

CREATE TABLE IF NOT EXISTS video_cache (
    cache_key TEXT PRIMARY KEY NOT NULL,
    path TEXT NOT NULL,
    duration REAL,
    subtitle_streams_json TEXT NOT NULL,
    cached_at TEXT NOT NULL,          -- ISO 8601 timestamp
    last_accessed TEXT NOT NULL,      -- ISO 8601 timestamp
    access_count INTEGER NOT NULL DEFAULT 0
);

-- Index for looking up cache entries by file path
CREATE INDEX IF NOT EXISTS idx_video_cache_path ON video_cache(path);

-- Index for LRU eviction (finding oldest accessed entries)
CREATE INDEX IF NOT EXISTS idx_video_cache_last_accessed ON video_cache(last_accessed);

-- ============================================================================
-- Job Queue Table (Crash Recovery)
-- ============================================================================

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY NOT NULL,
    job_type TEXT NOT NULL CHECK(job_type IN ('extract', 'ocr', 'embed', 'sync', 'quality_check', 'convert')),
    status TEXT NOT NULL CHECK(status IN ('pending', 'running', 'completed', 'failed', 'cancelled')) DEFAULT 'pending',
    input_path TEXT NOT NULL,
    output_path TEXT,
    progress REAL NOT NULL DEFAULT 0.0 CHECK(progress >= 0.0 AND progress <= 100.0),
    error TEXT,
    params_json TEXT NOT NULL,        -- JSON-serialized job parameters
    state_json TEXT,                  -- JSON-serialized intermediate state for resume
    created_at TEXT NOT NULL,         -- ISO 8601 timestamp
    started_at TEXT,                  -- ISO 8601 timestamp
    completed_at TEXT                 -- ISO 8601 timestamp
);

-- Index for querying jobs by status
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);

-- Index for querying jobs by type
CREATE INDEX IF NOT EXISTS idx_jobs_type ON jobs(job_type);

-- Index for finding resumable jobs (failed with state)
CREATE INDEX IF NOT EXISTS idx_jobs_resumable ON jobs(status, state_json) WHERE status = 'failed' AND state_json IS NOT NULL;

-- Index for sorting jobs by creation time
CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);

-- ============================================================================
-- Subtitles Table (Processed Subtitle Metadata)
-- ============================================================================

CREATE TABLE IF NOT EXISTS subtitles (
    id TEXT PRIMARY KEY NOT NULL,
    video_path TEXT,
    subtitle_path TEXT NOT NULL UNIQUE,
    format TEXT NOT NULL,
    language TEXT,
    entry_count INTEGER NOT NULL DEFAULT 0,
    total_duration REAL,
    avg_confidence REAL CHECK(avg_confidence IS NULL OR (avg_confidence >= 0.0 AND avg_confidence <= 100.0)),
    quality_score REAL CHECK(quality_score IS NULL OR (quality_score >= 0.0 AND quality_score <= 100.0)),
    quality_issues_json TEXT,         -- JSON-serialized quality issues
    created_at TEXT NOT NULL,         -- ISO 8601 timestamp
    modified_at TEXT NOT NULL         -- ISO 8601 timestamp
);

-- Index for finding subtitles by source video
CREATE INDEX IF NOT EXISTS idx_subtitles_video_path ON subtitles(video_path) WHERE video_path IS NOT NULL;

-- Index for finding subtitles by language
CREATE INDEX IF NOT EXISTS idx_subtitles_language ON subtitles(language) WHERE language IS NOT NULL;

-- Index for finding subtitles by format
CREATE INDEX IF NOT EXISTS idx_subtitles_format ON subtitles(format);

-- Index for finding high-quality subtitles
CREATE INDEX IF NOT EXISTS idx_subtitles_quality ON subtitles(quality_score DESC) WHERE quality_score IS NOT NULL;

-- ============================================================================
-- Settings Table (Application Configuration)
-- ============================================================================

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,              -- JSON-serialized value
    description TEXT,
    updated_at TEXT NOT NULL          -- ISO 8601 timestamp
);

-- Insert default settings
INSERT OR IGNORE INTO settings (key, value, description, updated_at) VALUES
    ('ui.theme', '"modern_dark"', 'UI theme name', datetime('now')),
    ('ui.completion_sound', '"chime"', 'Sound to play when operations complete', datetime('now')),
    ('files.conflict_mode', '"ask"', 'How to handle file conflicts (ask, overwrite, move)', datetime('now')),
    ('files.naming_template', '"{basename}.{language}"', 'Output file naming template', datetime('now')),
    ('ocr.language', '"eng"', 'Default OCR language', datetime('now')),
    ('ocr.preprocessing_enabled', 'true', 'Enable image preprocessing before OCR', datetime('now')),
    ('paths.last_input_dir', '""', 'Last used input directory', datetime('now')),
    ('paths.last_output_dir', '""', 'Last used output directory', datetime('now')),
    ('paths.preset_locations', '[]', 'JSON array of preset directory paths', datetime('now'));

-- ============================================================================
-- History Table (Audit Log)
-- ============================================================================

CREATE TABLE IF NOT EXISTS history (
    id TEXT PRIMARY KEY NOT NULL,
    timestamp TEXT NOT NULL,          -- ISO 8601 timestamp
    action TEXT NOT NULL,
    details_json TEXT NOT NULL,       -- JSON-serialized action details
    success INTEGER NOT NULL CHECK(success IN (0, 1)),
    error TEXT
);

-- Index for querying history by timestamp (most recent first)
CREATE INDEX IF NOT EXISTS idx_history_timestamp ON history(timestamp DESC);

-- Index for querying history by action type
CREATE INDEX IF NOT EXISTS idx_history_action ON history(action);

-- Index for finding failed operations
CREATE INDEX IF NOT EXISTS idx_history_failures ON history(success) WHERE success = 0;

-- ============================================================================
-- Database Version Tracking
-- ============================================================================

-- Electron applies this schema before opening the job queue.
