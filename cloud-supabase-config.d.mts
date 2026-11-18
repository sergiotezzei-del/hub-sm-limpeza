export const ORIGINAL_SUPABASE_URL: string;
export type CloudSupabaseConfig = Readonly<{
  url: string;
  anonKey: string;
  schema: "public";
  mode: "cloud";
  authStorageKey: string;
}>;
export function createCloudSupabaseConfig(env?: {
  readonly VITE_DB_URL?: string;
  readonly VITE_DB_PUBLIC_KEY?: string;
  readonly VITE_DB_SCHEMA?: string;
}): CloudSupabaseConfig;
