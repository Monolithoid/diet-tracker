import type { AdminUser, Me } from "@diet/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new ApiError(res.status, data.error ?? "error");
  return data;
}

/** The signed-in user, or null when nobody is signed in. */
export async function getMe(): Promise<Me | null> {
  try {
    return await call<Me>("GET", "/api/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

type Users = { users: AdminUser[] };
export const listUsers = () => call<Users>("GET", "/api/admin/users");
export const inviteUser = (email: string, role: "admin" | "user") => call<Users>("POST", "/api/admin/users", { email, role });
export const patchUser = (id: string, patch: { active?: boolean; role?: "admin" | "user" }) => call<Users>("PATCH", `/api/admin/users/${encodeURIComponent(id)}`, patch);
export const removeInvitation = (id: string) => call<Users>("DELETE", `/api/admin/users/${encodeURIComponent(id)}`);
export const logout = () => call<void>("POST", "/auth/logout");
export const deleteMe = (confirm: string) => call<void>("DELETE", "/api/me", { confirm });
