-- A member marks the reply of a turn as good or bad. A regenerated reply starts unrated;
-- the rating of the reply it replaced is kept with that reply.

ALTER TABLE chat_turns ADD COLUMN rating text CHECK (rating IN ('up', 'down'));
ALTER TABLE chat_replaced_replies ADD COLUMN rating text;
