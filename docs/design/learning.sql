-- KotoBun 设计稿 V1。仅在新建的 learning.db 或 :memory: 评审。
-- SQLite >= 3.38 (STRICT + JSON functions). 每个连接都需要开启外键。
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;

-- 由服务生成 UUID。相同路径被新文件占用时，先将旧记录置为 replaced。
CREATE TABLE video_source (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL CHECK (length(path) > 0),
    path_key TEXT NOT NULL CHECK (length(path_key) > 0),
    file_identity TEXT,
    state TEXT NOT NULL DEFAULT 'bound' CHECK (state IN ('bound','missing','replaced')),
    updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= 0)
) STRICT;
CREATE UNIQUE INDEX video_current_path ON video_source(path_key) WHERE state <> 'replaced';
CREATE INDEX video_by_identity ON video_source(file_identity) WHERE file_identity IS NOT NULL;

CREATE TABLE study_term (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('单词','表达','语法')),
    word TEXT NOT NULL CHECK (length(word) > 0),
    reading TEXT NOT NULL DEFAULT '',
    UNIQUE (kind, word, reading)
) STRICT;
CREATE INDEX term_by_word ON study_term(word, reading);

-- 三个时间字段与 StudyClip 同为秒。偏移可能使首尾都被截到 0。
CREATE TABLE study_clip (
    id TEXT PRIMARY KEY,
    term_id TEXT NOT NULL REFERENCES study_term(id) ON DELETE RESTRICT,
    video_id TEXT NOT NULL REFERENCES video_source(id) ON DELETE RESTRICT,
    cue_start_sec REAL NOT NULL,
    start_sec REAL NOT NULL CHECK (start_sec >= 0),
    end_sec REAL NOT NULL CHECK (end_sec >= start_sec),
    surface TEXT NOT NULL,
    ja TEXT NOT NULL,
    zh TEXT NOT NULL,
    meaning TEXT NOT NULL DEFAULT '',
    senses_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(senses_json) AND json_type(senses_json) = 'array'),
    learned INTEGER NOT NULL DEFAULT 0 CHECK (learned IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    saved_at_ms INTEGER NOT NULL CHECK (saved_at_ms >= 0),
    UNIQUE (term_id, video_id, cue_start_sec)
) STRICT;
CREATE INDEX clip_by_video ON study_clip(video_id, cue_start_sec);
CREATE INDEX clip_by_time ON study_clip(saved_at_ms DESC, id DESC);

CREATE TABLE clip_note (
    id INTEGER PRIMARY KEY,
    clip_id TEXT NOT NULL REFERENCES study_clip(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    model TEXT NOT NULL,
    UNIQUE (clip_id, question, answer)
) STRICT;

-- 同一原始导出件只导入一次。冲突项应先复核，禁止默默覆盖。
CREATE TABLE migration_receipt (
    source_key TEXT NOT NULL,
    source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64),
    source_count INTEGER NOT NULL CHECK (source_count >= 0),
    inserted_count INTEGER NOT NULL CHECK (inserted_count >= 0),
    duplicate_count INTEGER NOT NULL CHECK (duplicate_count >= 0),
    imported_at_ms INTEGER NOT NULL CHECK (imported_at_ms >= 0),
    PRIMARY KEY (source_key, source_sha256),
    CHECK (inserted_count + duplicate_count = source_count)
) STRICT;

PRAGMA user_version = 1;
COMMIT;
