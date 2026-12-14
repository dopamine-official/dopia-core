-- Pictures with one name are a bundle (3-2-9): they share the name and the description, and a
-- reply that names the bundle shows one of them. A picture with no name is in none: the
-- creator has it in the gallery, a chat never shows it. The pictures there were stay as they
-- are, each a bundle of one.
ALTER TABLE character_images DROP CONSTRAINT character_images_name;
ALTER TABLE character_images ALTER COLUMN name DROP NOT NULL;
