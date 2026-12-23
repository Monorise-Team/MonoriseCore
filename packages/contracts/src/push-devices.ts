import { z } from "zod";

export const PUSH_PLATFORMS = ["IOS", "ANDROID"] as const;
export const PushPlatform = z.enum(PUSH_PLATFORMS);
export type PushPlatform = z.infer<typeof PushPlatform>;

/** Identyfikator telefonu z Expo (`ExpoPushToken[…]` albo `ExponentPushToken[…]`). */
export const PUSH_TOKEN_REGEX = /^Expo(?:nent)?PushToken\[[^\s[\]]{10,200}\]$/;

/** Zapis telefonu osoby (ADR-0124). Osoba, firma i aplikacja wynikają wyłącznie z tokenu dostępu. */
export const RegisterPushDevice = z.strictObject({
  token: z.string().regex(PUSH_TOKEN_REGEX, "Niepoprawny identyfikator telefonu"),
  platform: PushPlatform,
});
export type RegisterPushDevice = z.infer<typeof RegisterPushDevice>;

/** Zapisany telefon; bez identyfikatora Expo, którego Core nigdy nie oddaje. */
export const PushDevice = z.object({
  id: z.uuid(),
  platform: PushPlatform,
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
});
export type PushDevice = z.infer<typeof PushDevice>;
