-- The models members pick from (CHAT BE 3-2-7). `id` is the model's name under `models` in
-- the AI server's config/models.yaml, so a row is added or removed only together with that file.
CREATE TABLE chat_models (
    id               text PRIMARY KEY,
    display_name     text        NOT NULL,
    provider         text        NOT NULL,
    credits_per_turn integer     NOT NULL CHECK (credits_per_turn >= 0),
    enabled          boolean     NOT NULL,
    is_default       boolean     NOT NULL DEFAULT false,
    position         integer     NOT NULL,
    updated_at       timestamptz NOT NULL DEFAULT now(),
    -- Rooms that picked no model use the default, so it can always generate.
    CONSTRAINT chat_models_default_enabled CHECK (enabled OR NOT is_default)
);

CREATE UNIQUE INDEX chat_models_one_default ON chat_models (is_default) WHERE is_default;

-- V13: only this server reads and writes the table.
ALTER TABLE chat_models ENABLE ROW LEVEL SECURITY;

-- 20 is what every reply cost before models had their own price (chat.credits_per_turn).
INSERT INTO chat_models (id, display_name, provider, credits_per_turn, enabled, is_default, position)
VALUES ('deepseek_low', 'DeepSeek V4.1 Flash', 'deepseek', 20, true, true, 1),
       ('opus_low', 'Claude Opus 5.5', 'anthropic', 20, true, false, 2),
       ('luna_none', 'GPT-6 Luna', 'openai', 20, true, false, 3);

-- NULL: the member picked none, and the room follows the default model.
ALTER TABLE chat_rooms
    ADD COLUMN model_id text REFERENCES chat_models (id);
