import { z } from "zod";

/** Exchanges between the web app and the server for accounts. Account fields only: never meals or stock. */
export const roleSchema = z.enum(["admin", "user"]);
export type Role = z.infer<typeof roleSchema>;

export const meSchema = z.strictObject({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: roleSchema,
});
export type Me = z.infer<typeof meSchema>;

/** What the admin sees of an account. There is no field for content, by design. */
export const adminUserSchema = meSchema.extend({
  active: z.boolean(),
  createdAt: z.number(),
  lastLoginAt: z.number().nullable(),
  lastSeenAt: z.number().nullable(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

export const inviteSchema = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(200),
  role: roleSchema.optional(),
});
export type Invite = z.infer<typeof inviteSchema>;

export const userPatchSchema = z.strictObject({
  active: z.boolean().optional(),
  role: roleSchema.optional(),
});
export type UserPatch = z.infer<typeof userPatchSchema>;

/** Deleting one's own account asks to type the e-mail address back. */
export const deleteMeSchema = z.strictObject({ confirm: z.string() });
