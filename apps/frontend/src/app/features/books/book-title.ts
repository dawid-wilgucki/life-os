/** Sites that sign the files they share, also without a full address. */
const SITE_NAME = /\b(?:z-?lib(?:rary)?|libgen|library genesis|anna.?s[ -]archive|pdf ?drive|docer|chomikuj)\b/i;
const SITE_ADDRESS =
  /(?:https?:|www\.)|[\p{L}\d-]+\.(?:com|org|net|info|biz|pl|eu|io|cc|to|me|li|is|rs|se|sk|ru|st|gs|co|app|xyz|site|online|club|pub|fm|tv)(?![\p{L}\d])/iu;

/**
 * Title for a file the user did not name: no extension, no underscores and no
 * bracketed site names. Other brackets, such as "(tom 1)", stay.
 */
export function titleFromFileName(name: string): string {
  const plain = tidy(name.replace(/\.(?:pdf|epub|mobi)$/i, '').replace(/_/g, ' '));
  const title = plain.replace(/\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}/g, (note) =>
    SITE_NAME.test(note) || SITE_ADDRESS.test(note) ? ' ' : note,
  );
  return tidy(title) || plain;
}

function tidy(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^[\s-]+|[\s-]+$/g, '');
}
