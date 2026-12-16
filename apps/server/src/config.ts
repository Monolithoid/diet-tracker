import type { AppOptions } from "./app";

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  staticDir?: string;
  /** 0 = none; 1 = one reverse proxy (Coolify's). */
  trustProxy: number;
  signIn: Pick<AppOptions, "auth" | "devUserEmail" | "adminEmail">;
}

/** Reads the environment; refuses to start with a configuration that would be unsafe. */
export function readConfig(env: Record<string, string | undefined>): Config {
  const production = env.NODE_ENV === "production";
  const base = {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "127.0.0.1",
    // Not `DATA_DIR`: deployments use that name for the folder of the host, and it must not leak in.
    dataDir: env.DIET_DATA_DIR ?? "./data",
    ...(env.STATIC_DIR ? { staticDir: env.STATIC_DIR } : {}),
    trustProxy: env.TRUST_PROXY === "1" ? 1 : 0,
  };
  if (env.DEV_USER_EMAIL) {
    if (production) throw new Error("DEV_USER_EMAIL must not be set in production");
    return { ...base, signIn: { devUserEmail: env.DEV_USER_EMAIL } };
  }
  const missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "PUBLIC_URL", "ADMIN_EMAIL"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`missing environment variables: ${missing.join(", ")}`);
  const publicUrl = env.PUBLIC_URL!.replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/.test(publicUrl)) throw new Error("PUBLIC_URL must look like https://host (no path)");
  if (production && !publicUrl.startsWith("https://")) throw new Error("PUBLIC_URL must be https in production");
  return {
    ...base,
    signIn: { auth: { clientId: env.GOOGLE_CLIENT_ID!, clientSecret: env.GOOGLE_CLIENT_SECRET!, publicUrl }, adminEmail: env.ADMIN_EMAIL! },
  };
}
