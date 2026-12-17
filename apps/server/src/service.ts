import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AdminUser, Me, Role } from "@diet/shared";
import { tx, type DB } from "./db";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Only ever built from what the same person just sent (e.g. problems found in their own paste). */
    readonly detail?: unknown,
  ) {
    super(code);
  }
}

export interface User extends Me {
  active: boolean;
}

const SESSION_TTL_MS = 30 * 24 * 3600_000;
const LOGIN_TTL_MS = 10 * 60_000;
export const MAX_LOGIN_ATTEMPTS = 1000;
/** The "last seen" date is written at most this often per user. */
export const SEEN_EVERY_MS = 5 * 60_000;

type Row = Record<string, unknown>;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Accounts, the guest list and sign-in. Never touches anyone's meals or stock. */
export class Service {
  constructor(
    readonly db: DB,
    readonly now: () => number,
  ) {}

  private toUser(r: Row): User {
    return { id: String(r.id), email: String(r.email), name: r.name === null ? null : String(r.name), picture: r.picture == null ? null : String(r.picture), nickname: r.nickname == null ? null : String(r.nickname), avatar: r.avatar == null ? null : String(r.avatar), role: r.role as Role, active: Number(r.active) === 1 };
  }
  private row(id: string): Row {
    const r = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new HttpError(404, "user_not_found");
    return r;
  }

  /** Find or create an account (the guest list). E-mail addresses are case-insensitive. */
  ensureUser(email: string, role: Role = "user"): User {
    const e = email.trim().toLowerCase();
    const existing = this.db.prepare("SELECT * FROM users WHERE email = ?").get(e) as Row | undefined;
    if (existing) return this.toUser(existing);
    const id = randomUUID();
    this.db.prepare("INSERT INTO users (id, email, role, created_at) VALUES (?, ?, ?, ?)").run(id, e, role, this.now());
    return { id, email: e, name: null, picture: null, nickname: null, avatar: null, role, active: true };
  }

  /** The configured first admin: created if missing, promoted and re-enabled if not. */
  ensureAdmin(email: string): User {
    const u = this.ensureUser(email, "admin");
    if (u.role !== "admin" || !u.active) this.db.prepare("UPDATE users SET role = 'admin', active = 1 WHERE id = ?").run(u.id);
    return { ...u, role: "admin", active: true };
  }

  /**
   * Start-up: make sure somebody can administer the site. Only acts when there is no active
   * administrator, so removing or demoting the configured address later is not undone at reboot.
   */
  bootstrapAdmin(email: string) {
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get() as { n: number }).n;
    if (n === 0) this.ensureAdmin(email);
  }

  invite(email: string, role: Role = "user"): User {
    const e = email.trim().toLowerCase();
    if (this.db.prepare("SELECT 1 AS x FROM users WHERE email = ?").get(e)) throw new HttpError(409, "already_invited");
    return this.ensureUser(e, role);
  }

  /** Accounts and activity only. */
  listUsers(): AdminUser[] {
    const rows = this.db.prepare("SELECT * FROM users ORDER BY created_at, email").all() as Row[];
    return rows.map((r) => ({
      id: String(r.id),
      email: String(r.email),
      role: r.role as Role,
      active: Number(r.active) === 1,
      nickname: r.nickname === null ? null : String(r.nickname),
      avatar: r.avatar === null ? null : String(r.avatar),
      createdAt: Number(r.created_at),
      lastLoginAt: r.last_login_at === null ? null : Number(r.last_login_at),
      lastSeenAt: r.last_seen_at === null ? null : Number(r.last_seen_at),
    }));
  }

  /** Admin changes. An admin cannot change their own account, so one active admin always remains. */
  updateUser(actorId: string, id: string, patch: { active?: boolean; role?: Role }): User {
    if (actorId === id) throw new HttpError(400, "cannot_modify_self");
    this.row(id);
    tx(this.db, () => {
      if (patch.role) this.db.prepare("UPDATE users SET role = ? WHERE id = ?").run(patch.role, id);
      if (patch.active !== undefined) {
        this.db.prepare("UPDATE users SET active = ? WHERE id = ?").run(patch.active ? 1 : 0, id);
        if (!patch.active) this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(id);
      }
    });
    return this.toUser(this.row(id));
  }

  /** A person chooses their own nickname and avatar; empty means none. */
  updateProfile(id: string, p: { nickname: string | null; avatar: string | null }): User {
    this.row(id);
    this.db.prepare("UPDATE users SET nickname = ?, avatar = ? WHERE id = ?").run(p.nickname || null, p.avatar || null, id);
    return this.toUser(this.row(id));
  }

  /** Remove an invitation that was never used; anyone who has signed in is deactivated instead. */
  deleteInvitation(actorId: string, id: string) {
    if (actorId === id) throw new HttpError(400, "cannot_modify_self");
    if (this.row(id).last_login_at !== null) throw new HttpError(409, "has_signed_in");
    this.db.prepare("DELETE FROM users WHERE id = ?").run(id);
  }

  /** A person erases their own account; their sessions and data go with it (ON DELETE CASCADE). */
  deleteAccount(user: User, confirm: string) {
    if (confirm.trim().toLowerCase() !== user.email) throw new HttpError(400, "confirmation_mismatch");
    tx(this.db, () => {
      if (user.role === "admin") {
        const others = this.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?").get(user.id) as { n: number };
        if (others.n === 0) throw new HttpError(409, "last_admin");
      }
      this.db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
    });
  }

  // ---- Google sign-in ----
  createLoginAttempt(state: string, nonce: string, verifier: string) {
    const t = this.now();
    this.db.prepare("DELETE FROM login_attempts WHERE expires_at < ?").run(t);
    this.db.prepare("INSERT INTO login_attempts (state, nonce, verifier, expires_at) VALUES (?, ?, ?, ?)").run(state, nonce, verifier, t + LOGIN_TTL_MS);
    // Hard cap: a flood of logins cannot grow the table; the oldest attempts are dropped first.
    this.db.prepare("DELETE FROM login_attempts WHERE state NOT IN (SELECT state FROM login_attempts ORDER BY expires_at DESC LIMIT ?)").run(MAX_LOGIN_ATTEMPTS);
  }

  /** Single use. */
  takeLoginAttempt(state: string): { nonce: string; verifier: string } | undefined {
    const r = this.db.prepare("SELECT * FROM login_attempts WHERE state = ? AND expires_at > ?").get(state, this.now()) as Row | undefined;
    this.db.prepare("DELETE FROM login_attempts WHERE state = ?").run(state);
    return r ? { nonce: String(r.nonce), verifier: String(r.verifier) } : undefined;
  }

  /** Open a session for an invited, active user. Returns the cookie token, or null if not allowed. */
  signIn(email: string, name: string | null, picture: string | null = null): { token: string; user: User } | null {
    const r = this.db.prepare("SELECT * FROM users WHERE email = ?").get(email.trim().toLowerCase()) as Row | undefined;
    if (!r || Number(r.active) !== 1) return null;
    const t = this.now();
    this.db.prepare("UPDATE users SET last_login_at = ?, last_seen_at = ?, name = COALESCE(?, name), picture = COALESCE(?, picture) WHERE id = ?").run(t, t, name, picture, String(r.id));
    this.db.prepare("DELETE FROM auth_sessions WHERE expires_at < ?").run(t);
    const token = randomBytes(32).toString("base64url");
    this.db.prepare("INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(sha256(token), String(r.id), t, t + SESSION_TTL_MS);
    return { token, user: this.toUser({ ...r, name: name ?? r.name, picture: picture ?? r.picture }) };
  }

  /** The user of a live session (active account, not expired); notes the activity. */
  userBySession(token: string): User | null {
    const t = this.now();
    const r = this.db
      .prepare("SELECT u.* FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1")
      .get(sha256(token), t) as Row | undefined;
    if (!r) return null;
    const seen = r.last_seen_at === null ? null : Number(r.last_seen_at);
    if (seen === null || t - seen >= SEEN_EVERY_MS) this.db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").run(t, String(r.id));
    return this.toUser(r);
  }

  signOut(token: string) {
    this.db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(sha256(token));
  }
}
