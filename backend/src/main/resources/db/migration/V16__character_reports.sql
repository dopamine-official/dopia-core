-- A member reports a character from its chat room. An operator reads the rows and acts by hand.
-- The same character can be reported again; chat-server caps how many one member makes in a day.

CREATE TABLE character_reports (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    character_id uuid NOT NULL REFERENCES characters (id) ON DELETE CASCADE,
    reporter_id  uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    -- The room the report was made from, when it is the reporter's room with this character.
    room_id      uuid,
    reason       text NOT NULL CHECK (reason IN ('minor_sexual', 'illegal_harmful', 'rights_infringement', 'other')),
    detail       text NOT NULL DEFAULT '',
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX character_reports_reporter ON character_reports (reporter_id, created_at);

ALTER TABLE character_reports ENABLE ROW LEVEL SECURITY;
