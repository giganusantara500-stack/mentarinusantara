export const PLATFORM_NAME = "Giga Mentari Nusantara";
export const OWNER_NAME = "Aris Purwanto";
export const OWNER_USERNAME = "giganusantara";

export function accountHolderName(username: string | null | undefined, stored: string) {
  if (username !== OWNER_USERNAME) return stored;
  const name = stored.trim();
  if (!name || name === PLATFORM_NAME) return OWNER_NAME;
  return name;
}
export const LOKET_VERSION_LABEL = "versi 1.0.0.38";
