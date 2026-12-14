-- Prologue images: pictures shown above the first message when a chat starts (CHARACTER 3-2-3).
-- An ordered list of addresses on the character and on its revision. The server holds the real
-- limit as a setting; the database only refuses what no setting would allow.

ALTER TABLE characters
    ADD COLUMN prologue_images jsonb NOT NULL DEFAULT '[]'::jsonb
        CONSTRAINT characters_prologue_images CHECK (
            jsonb_typeof(prologue_images) = 'array' AND jsonb_array_length(prologue_images) <= 15
        );

ALTER TABLE character_revisions
    ADD COLUMN prologue_images jsonb NOT NULL DEFAULT '[]'::jsonb
        CONSTRAINT character_revisions_prologue_images CHECK (
            jsonb_typeof(prologue_images) = 'array' AND jsonb_array_length(prologue_images) <= 15
        );

-- Approving a revision copies its prologue images too. The files it replaces stay: rooms that
-- began before show them in their first message.
CREATE OR REPLACE FUNCTION character_revisions_approved() RETURNS trigger
    LANGUAGE plpgsql AS
$$
DECLARE
    public_image text;
BEGIN
    SELECT image_url INTO public_image
    FROM characters
    WHERE id = NEW.character_id AND status = 'approved' AND deleted_at IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'character % is not public, its revision cannot be approved', NEW.character_id;
    END IF;
    -- The thumbnail the edit replaces: nothing shows it from now on.
    IF public_image IS DISTINCT FROM NEW.image_url AND coalesce(public_image, '') <> '' THEN
        INSERT INTO discarded_files (url) VALUES (public_image);
    END IF;
    -- The copies were what others saw until now. Their files stay: replies in rooms that exist
    -- show those pictures by address.
    DELETE FROM character_images WHERE character_id = NEW.character_id AND public_copy;
    UPDATE characters
    SET name                  = NEW.name,
        character_name        = NEW.character_name,
        tagline               = NEW.tagline,
        first_message         = NEW.first_message,
        personality           = NEW.personality,
        speech_style          = NEW.speech_style,
        world_setting         = NEW.world_setting,
        status_window_enabled = NEW.status_window_enabled,
        status_window_format  = NEW.status_window_format,
        status_window_initial = NEW.status_window_initial,
        status_window_rules   = NEW.status_window_rules,
        gender                = NEW.gender,
        age                   = NEW.age,
        image_url             = NEW.image_url,
        prologue_images       = NEW.prologue_images,
        is_adult              = NEW.is_adult,
        has_image_revision    = false
    WHERE id = NEW.character_id;
    DELETE FROM character_revisions WHERE character_id = NEW.character_id;
    RETURN NULL;
END
$$;

CREATE OR REPLACE VIEW character_review_queue AS
SELECT id AS character_id, 'new' AS kind, submitted_at, creator_id, source_locale,
       name, character_name, tagline, first_message, personality, speech_style, world_setting,
       status_window_enabled, status_window_format, status_window_initial, status_window_rules,
       gender, age, image_url, is_adult, has_image_revision, prologue_images
FROM characters
WHERE status = 'pending' AND deleted_at IS NULL
UNION ALL
SELECT r.character_id, 'edit', r.submitted_at, c.creator_id, r.source_locale,
       r.name, r.character_name, r.tagline, r.first_message, r.personality, r.speech_style, r.world_setting,
       r.status_window_enabled, r.status_window_format, r.status_window_initial, r.status_window_rules,
       r.gender, r.age, r.image_url, r.is_adult, c.has_image_revision, r.prologue_images
FROM character_revisions r
JOIN characters c ON c.id = r.character_id
WHERE r.status = 'pending'
ORDER BY submitted_at;

ALTER VIEW character_review_queue SET (security_invoker = true);
