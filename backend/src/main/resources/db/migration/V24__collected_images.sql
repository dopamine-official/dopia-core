-- The pictures a member has been shown by a character (CHAT BE 3-2-8). Keyed by account and
-- character, not by room, so deleting a room keeps what was collected in it.
CREATE TABLE chat_collected_images (
    account_id   uuid        NOT NULL,
    character_id uuid        NOT NULL,
    image_url    text        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, character_id, image_url)
);

-- V13: only this server reads and writes the table.
ALTER TABLE chat_collected_images ENABLE ROW LEVEL SECURITY;

-- Every picture already shown, deleted rooms included. A saved tag holds an address; a reply
-- kept as the model wrote it may still hold a name, which is no picture.
INSERT INTO chat_collected_images (account_id, character_id, image_url, created_at)
SELECT r.owner_account_id, r.character_id, tag[1], min(m.created_at)
FROM chat_messages m
         JOIN chat_turns t ON t.id = m.turn_id AND t.status = 'completed'
         JOIN chat_rooms r ON r.id = m.room_id
         CROSS JOIN LATERAL regexp_matches(m.content, '\{\{img::([^{}\n]+)\}\}', 'g') AS tag
WHERE m.role = 'assistant'
  AND r.owner_account_id IS NOT NULL
  AND tag[1] ~ '^(https?://|/)'
GROUP BY r.owner_account_id, r.character_id, tag[1];
