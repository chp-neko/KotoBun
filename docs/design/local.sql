-- 后续设计 V2。仅用于已经执行 learning.sql 的实验库。
-- 当前应用仍使用原有 JSON、IndexedDB 与 localStorage。
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;

-- 仅存显式导入的根。扫描发现的子目录和列表由文件系统生成。
CREATE TABLE library_root (
    path_key TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('folder','file')),
    video_id TEXT REFERENCES video_source(id) ON DELETE RESTRICT,
    CHECK ((kind = 'folder' AND video_id IS NULL) OR (kind = 'file' AND video_id IS NOT NULL))
) STRICT;
CREATE INDEX root_by_video ON library_root(video_id);

CREATE TABLE episode_state (
    video_id TEXT PRIMARY KEY REFERENCES video_source(id) ON DELETE RESTRICT,
    position_sec REAL NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
    has_layout INTEGER NOT NULL DEFAULT 0 CHECK (has_layout IN (0,1)),
    layout_json TEXT CHECK (layout_json IS NULL OR json_valid(layout_json)),
    subtitle_choice TEXT NOT NULL DEFAULT 'ask' CHECK (subtitle_choice IN ('ask','mask','load')),
    offset_sec REAL NOT NULL DEFAULT 0,
    languages_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(languages_json)),
    removed_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(removed_json)),
    cue_edits_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(cue_edits_json)),
    ocr_fixes_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(ocr_fixes_json))
) STRICT;

-- 独立记录最近列表，移除历史时仍能保留本集设置和收藏。
CREATE TABLE recent_video (
    video_id TEXT PRIMARY KEY REFERENCES video_source(id) ON DELETE RESTRICT,
    last_opened_ms INTEGER NOT NULL CHECK (last_opened_ms >= 0),
    duration_sec REAL NOT NULL DEFAULT 0 CHECK (duration_sec >= 0),
    thumb_ref TEXT,
    cover_ref TEXT
) STRICT;
CREATE INDEX recent_by_time ON recent_video(last_opened_ms DESC);

CREATE TABLE daily_activity (
    local_date TEXT PRIMARY KEY CHECK (length(local_date) = 10),
    watch_sec INTEGER NOT NULL CHECK (watch_sec >= 0),
    chars INTEGER NOT NULL CHECK (chars >= 0)
) STRICT;
CREATE TABLE lookup_stat (
    word TEXT PRIMARY KEY,
    hits INTEGER NOT NULL CHECK (hits > 0)
) STRICT;

-- 保存用户选择的原文件副本，保留编码。
CREATE TABLE manual_subtitle (
    video_id TEXT NOT NULL REFERENCES video_source(id) ON DELETE RESTRICT,
    name_key TEXT NOT NULL,
    name TEXT NOT NULL,
    content BLOB NOT NULL,
    PRIMARY KEY (video_id, name_key)
) STRICT;
-- 归档仅用于检索。收藏中的例句快照有独立生命周期。
CREATE TABLE corpus_cue (
    video_id TEXT NOT NULL REFERENCES video_source(id) ON DELETE RESTRICT,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL CHECK (end_sec >= start_sec),
    ja TEXT NOT NULL,
    zh TEXT NOT NULL,
    other TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (video_id, ordinal)
) STRICT;
CREATE INDEX cue_by_time ON corpus_cue(video_id, start_sec);
-- 缓存只登记已发布清单及其版本。排队状态仍由调度器持有。
CREATE TABLE subtitle_cache (
    version_key TEXT PRIMARY KEY CHECK (length(version_key) = 64),
    video_id TEXT NOT NULL REFERENCES video_source(id) ON DELETE RESTRICT,
    owner_key TEXT NOT NULL,
    published_at_ms INTEGER NOT NULL CHECK (published_at_ms >= 0)
) STRICT;
CREATE INDEX cache_by_video ON subtitle_cache(video_id);
PRAGMA user_version = 2;
COMMIT;
