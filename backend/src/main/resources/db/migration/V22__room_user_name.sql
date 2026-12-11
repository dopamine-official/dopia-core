-- What the user's character is called in this room (CHAT 3-2-3). Null until the user saves one:
-- the room has no first message until then.
ALTER TABLE chat_rooms
    ADD COLUMN user_name text;
