import { SDK_VERSION, YARD_VERSION } from './generated/version.js';

/**
 * The header each request names the SDK in, and the app beside it. A web page has the browser's
 * name for it, and may not set another across sites.
 */
export function nameOf(app?: string): Record<string, string> {
  if ('location' in globalThis && globalThis.location) return {};
  const name = `yard-js/${SDK_VERSION} (${YARD_VERSION})`;
  return { 'User-Agent': app ? `${name} ${app}` : name };
}
