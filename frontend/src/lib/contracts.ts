import { z } from "zod";
export const accountIdentitySchema = z.object({ account_id: z.string() });
export const accountSchema = z.object({
  account_id: z.string(),
  is_guest: z.boolean(),
  nickname: z.string().nullable(),
  photo_url: z.string().nullable(),
  adult_mode: z.boolean(),
  adult_verified: z.boolean(),
  adult_verification_rejected: z.boolean(),
  consent_required: z.boolean(),
  // The request region's consent items in display order; `document_url` may be empty.
  consent_items: z.array(
    z.object({
      id: z.string(),
      required: z.boolean(),
      version: z.string(),
      document_url: z.string(),
    }),
  ),
  // Whether the server lets this account make characters (CHARACTER web 2-2-2): off
  // unless it says on.
  character_creation_enabled: z.boolean().default(false),
});
export type Account = z.infer<typeof accountSchema>;
export const characterSchema = z.object({
  id: z.string(),
  name: z.string(),
  image_url: z.string(),
});
export const homeSchema = z.object({
  banner: z
    .object({
      id: z.string(),
      image_url: z.string(),
      // Null: the banner is a picture only (CHARACTER web 4-1-2).
      link_url: z.string().nullable(),
    })
    .nullable(),
  sections: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      characters: z.array(
        characterSchema.extend({
          tagline: z.string(),
          creator_name: z.string(),
          image_count: z.number(),
        }),
      ),
    }),
  ),
});
export const messageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  created_at: z.string(),
  client_message_id: z.string().nullable(),
  turn_status: z.enum(["generating", "completed", "failed"]).nullable(),
  error_code: z.string().nullable(),
  // The member's own mark on a reply; absent on messages saved before ratings existed.
  rating: z.enum(["up", "down"]).nullish(),
});
export type Message = z.infer<typeof messageSchema>;
export const roomSchema = z.object({
  room_id: z.string(),
  // What the character calls the user here. Null until saved: the room asks for it then.
  user_name: z.string().nullable().default(null),
  // `images` are the pictures a reply's {{img::name}} tags stand for (lib/scene-images.ts).
  character: characterSchema.extend({
    images: z
      .array(z.object({ name: z.string(), image_url: z.string() }))
      .default([]),
  }),
  messages: z.array(messageSchema),
  generating: z.boolean(),
  // The model this room generates with. Turned off, the room cannot send until another is picked.
  model: z
    .object({
      id: z.string(),
      name: z.string(),
      provider: z.string(),
      enabled: z.boolean().default(true),
    })
    .optional(),
  // Every model that is on, in the order the picker lists them.
  models: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        provider: z.string(),
        credits_per_turn: z.number(),
      }),
    )
    .default([]),
});
export type Room = z.infer<typeof roomSchema>;
// A slot with no address is a picture not collected yet (CHAT 4-2-12).
export const collectionSchema = z.object({
  images: z.array(z.object({ image_url: z.string().nullable() })),
  removed_images: z.array(z.object({ image_url: z.string() })).default([]),
});
const adminModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  credits_per_turn: z.number(),
  enabled: z.boolean(),
  is_default: z.boolean(),
});
export type AdminModel = z.infer<typeof adminModelSchema>;
export const adminModelsSchema = z.object({
  models: z.array(adminModelSchema),
});
export const recentSchema = z.object({
  chats: z.array(
    z.object({
      room_id: z.string(),
      character: characterSchema,
      last_message: z.string().nullable(),
      updated_at: z.string(),
    }),
  ),
});
export type RecentResponse = z.infer<typeof recentSchema>;
const characterStatus = z.enum(["draft", "pending", "approved", "rejected"]);
// draft: the pictures of a public character were changed and not submitted yet.
const revisionStatus = z.enum(["pending", "rejected", "draft"]).nullable();
export const myCharactersSchema = z.object({
  characters: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullable(),
      image_url: z.string().nullable(),
      status: characterStatus,
      revision_status: revisionStatus,
      rejection_reason: z.string().nullable(),
      updated_at: z.string(),
    }),
  ),
});
export type MyCharacter = z.infer<
  typeof myCharactersSchema
>["characters"][number];
/**
 * A situation image. Pictures with one name are a bundle: they share the name and the
 * description, and a reply that names the bundle shows one of them. A picture with no name is
 * in the gallery only (CHARACTER web 4-1-11).
 */
export const characterImageSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  description: z.string(),
  image_url: z.string(),
  position: z.number(),
});
export type CharacterImage = z.infer<typeof characterImageSchema>;
/** A bundle after its name or description was changed. */
export const characterBundleSchema = z.object({
  name: z.string(),
  description: z.string(),
});
/** A creator's own character, as the creation screen loads and saves it (CHARACTER web 4-1-7). */
export const characterDetailSchema = z.object({
  id: z.string(),
  status: characterStatus,
  revision_status: revisionStatus,
  rejection_reason: z.string().nullable(),
  name: z.string().nullable(),
  character_name: z.string().nullable(),
  tagline: z.string().nullable(),
  personality: z.string().nullable(),
  speech_style: z.string().nullable(),
  world_setting: z.string().nullable(),
  first_message: z.string().nullable(),
  status_window_enabled: z.boolean(),
  status_window_format: z.string().nullable(),
  status_window_initial: z.string().nullable(),
  status_window_rules: z.string().nullable(),
  gender: z.enum(["female", "male"]).nullable(),
  age: z.number().nullable(),
  is_adult: z.boolean(),
  image_url: z.string().nullable(),
  images: z.array(characterImageSchema),
  updated_at: z.string(),
});
export type CharacterDetail = z.infer<typeof characterDetailSchema>;
export const openSchema = z.object({
  room_id: z.string(),
  created: z.boolean(),
});
export const sendSchema = z.object({
  content: z.string().trim().min(1).max(4000),
  client_message_id: z.uuid(),
});
export const scenarioSchema = z.object({
  response: z.enum(["normal", "slow", "fail", "disconnect"]),
  home: z.enum(["normal", "empty", "error"]),
});
export type Scenario = z.infer<typeof scenarioSchema>;
export const eventsSchema = z.array(
  z.object({
    name: z.string(),
    at: z.string(),
    account_id: z.string(),
    properties: z.record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
    ),
  }),
);
export type LocalEvent = z.infer<typeof eventsSchema>[number];
export class ApiError extends Error {
  constructor(
    public code: string,
    public status = 500,
    public detail?: unknown,
  ) {
    super(code);
  }
}
