/** Link names are 4 to 64 URL-safe characters (see src/lib/ids.ts in the Worker). */
const LINK_NAME = /^[A-Za-z0-9_-]{4,64}$/;

/** Pages of this app that share the single-segment address space with links. */
const APP_PAGES = new Set(["login", "set-password", "dashboard", "upload", "cost", "users", "account"]);

/**
 * The link name in what someone typed or pasted, or null. A full address counts
 * only on this site, so the result can never lead anywhere else.
 */
export function parseLinkName(input: string, host: string): string | null {
  let name = input.trim();
  const address = /^(?:https?:\/\/)?([^/\s]+)\/(.*)$/i.exec(name);
  if (address) {
    if (address[1].toLowerCase() !== host.toLowerCase()) return null;
    name = address[2].replace(/[?#].*$/, "").replace(/\/$/, "");
  }
  // People read "otter-mole-yak" aloud as three words.
  name = name.replace(/\s+/g, "-");
  return LINK_NAME.test(name) && !APP_PAGES.has(name.toLowerCase()) ? name : null;
}
