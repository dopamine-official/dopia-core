-- A member asks for the last reply again: the turn generates once more and its reply is replaced.
-- The reply it had is kept here, with the AI request that wrote it, to read what members threw away.

-- The AI request of a regeneration under way; it becomes the turn's ai_request_id when it completes.
ALTER TABLE chat_turns ADD COLUMN regenerate_request_id text;

CREATE TABLE chat_replaced_replies (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    turn_id       uuid NOT NULL REFERENCES chat_turns (id) ON DELETE CASCADE,
    ai_request_id text NOT NULL,
    content       text NOT NULL,
    model         text,
    created_at    timestamptz NOT NULL,
    replaced_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_replaced_replies_turn ON chat_replaced_replies (turn_id);

ALTER TABLE chat_replaced_replies ENABLE ROW LEVEL SECURITY;
