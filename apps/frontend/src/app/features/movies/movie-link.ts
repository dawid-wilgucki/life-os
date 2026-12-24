/** Film details handed over in the URL fragment (`#add=…`) by the browser extension. */
export interface MovieDraft {
  title: string;
  pageUrl: string;
  embedUrl: string;
  posterUrl: string;
}

/** Normalise to an https URL; null when the text is not a usable web address. */
export function toHttps(text: string): string | null {
  let value = text.trim();
  if (value.startsWith('//')) value = 'https:' + value;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Player address from a pasted `<iframe>` snippet or a plain link. */
export function parseEmbed(text: string): string | null {
  const src = text.match(/<iframe\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
  if (src) return toHttps((src[1] ?? src[2] ?? src[3]).replace(/&amp;/g, '&'));
  return toHttps(text);
}

/**
 * Decode `add=<base64url of UTF-8 JSON>`. One opaque value, because the router
 * decodes the fragment itself and would break up nested URLs. Anyone can link
 * here, so this only prefills the form; the user still confirms.
 */
export function readDraft(fragment: string | null): MovieDraft | null {
  const encoded = fragment?.match(/^add=([\w-]+)$/)?.[1];
  if (!encoded) return null;
  try {
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0))));
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const link = (v: unknown) => toHttps(text(v)) ?? '';
    const draft = {
      title: text(data.title),
      pageUrl: link(data.pageUrl),
      embedUrl: link(data.embedUrl),
      posterUrl: link(data.posterUrl),
    };
    return draft.pageUrl || draft.embedUrl ? draft : null;
  } catch {
    return null;
  }
}
