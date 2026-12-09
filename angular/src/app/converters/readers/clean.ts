/**
 * What a file carries that is not configuration, because of the way it was saved:
 * the marks of its encoding, the escape sequences of a terminal, the characters that
 * a terminal uses to write over a line.
 *
 * `cleanText` removes them before a file is read. It never adds or removes a line of a
 * file that has line feeds, so that the line numbers of the messages are those of the file.
 */

/** The escape sequences of a terminal: colours, "erase the line", cursor moves. */
const ESCAPE_SEQUENCE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

/** A character and the backspace that erases it. */
const BACKSPACED = /[^\x08]\x08/;

/** A share of NUL characters above this is the sign of a file in UTF-16 that was read as bytes. */
const UTF16_NUL_SHARE = 0.2;
/** In UTF-16, the bytes on the side of the high bytes are zero at least this many times more often than the others. */
const UTF16_NUL_RATIO = 4;

export function cleanText(text: string): string {
  let cleaned = text;
  // A file in UTF-16 that was read as UTF-8: two characters for its byte order mark, and a NUL between its characters.
  if (cleaned.includes('\u0000')) cleaned = cleaned.replace(/^\ufffd\ufffd/, '').replace(/\u0000/g, '');
  cleaned = cleaned.replace(/^\ufeff/, '');
  // The line endings of the first Macintosh: a file without any line feed.
  if (!cleaned.includes('\n') && cleaned.includes('\r')) cleaned = cleaned.replace(/\r/g, '\n');
  if (!/[\r\u001b\b]/.test(cleaned)) return cleaned;
  return cleaned
    .split('\n')
    .map((line) => {
      // Some terminals end a line with two carriage returns.
      let content = line.replace(/\r+$/, '').replace(ESCAPE_SEQUENCE, '');
      // A backspace erases the character before it: a pager erases its "--More--" that way.
      while (BACKSPACED.test(content)) content = content.replace(BACKSPACED, '');
      content = content.replace(/\x08/g, '');
      // A carriage return inside a line sends the cursor back to the margin: what follows is written
      // over what was there.
      const lastReturn = content.lastIndexOf('\r');
      return lastReturn < 0 ? content : content.slice(lastReturn + 1);
    })
    .join('\n');
}

/**
 * The text of a file from its bytes. Configurations are saved in UTF-8 or in plain ASCII,
 * but Windows PowerShell redirects the output of a command to a file in UTF-16, and old
 * tools write in the code page of Windows.
 */
export function decodeConfigFile(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  // UTF-16 without its byte order mark: every other byte of a text in ASCII is zero. A character
  // outside Latin-1 can have its zero on the other side ("00 4E" for U+4E00 in little endian), so the
  // two sides are compared: the side of the high bytes has many more zeros than the other.
  const sample = bytes.subarray(0, 4096);
  const zeros = (parity: number): number => sample.reduce((count, byte, index) => (byte === 0 && index % 2 === parity ? count + 1 : count), 0);
  const [even, odd] = [zeros(0), zeros(1)];
  const mostly = (high: number, low: number): boolean => sample.length >= 2 && high > sample.length * UTF16_NUL_SHARE && high > low * UTF16_NUL_RATIO;
  if (mostly(odd, even)) return new TextDecoder('utf-16le').decode(bytes);
  if (mostly(even, odd)) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Not UTF-8: the code page of Windows for western Europe reads every byte.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
