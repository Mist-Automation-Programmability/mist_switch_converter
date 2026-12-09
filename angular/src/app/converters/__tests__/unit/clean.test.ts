import { describe, expect, it } from 'vitest';
import { cleanText, decodeConfigFile } from '../../readers/clean';

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);
const utf16 = (text: string, littleEndian: boolean, bom: boolean): Uint8Array => {
  const out: number[] = bom ? (littleEndian ? [0xff, 0xfe] : [0xfe, 0xff]) : [];
  for (const char of text) {
    const code = char.charCodeAt(0);
    out.push(...(littleEndian ? [code & 0xff, code >> 8] : [code >> 8, code & 0xff]));
  }
  return bytes(...out);
};

describe('Cleaning of the text of a file', () => {
  it('leaves a clean text as it is', () => {
    const text = 'hostname sw1\n!\ninterface GigabitEthernet1/0/1\n description Printer\n';

    expect(cleanText(text)).toBe(text);
  });

  it('removes the mark at the start of a file saved as UTF-8 by Windows', () => {
    expect(cleanText('\ufeffhostname sw1\n')).toBe('hostname sw1\n');
  });

  it('removes Windows line endings, also the doubled ones of some terminal logs', () => {
    expect(cleanText('hostname sw1\r\n!\r\r\nend\r\n')).toBe('hostname sw1\n!\nend\n');
  });

  it('reads a file that only has carriage returns as line endings', () => {
    expect(cleanText('hostname sw1\r!\rend\r')).toBe('hostname sw1\n!\nend\n');
  });

  it('removes the colour and cursor codes that a terminal log keeps', () => {
    expect(cleanText('\u001b[1mhostname\u001b[0m sw1\n\u001b[2K\u001b[?25hinterface Vlan10\n')).toBe('hostname sw1\ninterface Vlan10\n');
  });

  it('keeps what a pager wrote last on a line that it wrote twice', () => {
    expect(cleanText(' --More-- \r          \r switchport access vlan 10\n')).toBe(' switchport access vlan 10\n');
  });

  it('applies the backspaces with which a Cisco pager erases its "--More--"', () => {
    const back = '\b'.repeat(9);

    expect(cleanText(`!\n --More-- ${back}        ${back} switchport access vlan 10\n`)).toBe('!\n switchport access vlan 10\n');
  });

  it('removes the NUL characters of a UTF-16 file that was read as UTF-8', () => {
    const misread = '\ufffd\ufffd' + [...'hostname sw1\n'].map((char) => `${char}\u0000`).join('');

    expect(cleanText(misread)).toBe('hostname sw1\n');
  });
});

describe('Decoding of the bytes of a file', () => {
  const text = 'hostname sw1\r\ninterface Vlan10\r\n';

  it('reads UTF-8, with or without its mark', () => {
    expect(decodeConfigFile(new TextEncoder().encode('description étage 2\n'))).toBe('description étage 2\n');
    expect(cleanText(decodeConfigFile(bytes(0xef, 0xbb, 0xbf, 0x68, 0x69)))).toBe('hi');
  });

  it('reads UTF-16 with a byte-order mark, as PowerShell redirections write it', () => {
    expect(cleanText(decodeConfigFile(utf16(text, true, true)))).toBe('hostname sw1\ninterface Vlan10\n');
    expect(cleanText(decodeConfigFile(utf16(text, false, true)))).toBe('hostname sw1\ninterface Vlan10\n');
  });

  it('reads UTF-16 without a mark', () => {
    expect(cleanText(decodeConfigFile(utf16(text, true, false)))).toBe('hostname sw1\ninterface Vlan10\n');
    expect(cleanText(decodeConfigFile(utf16(text, false, false)))).toBe('hostname sw1\ninterface Vlan10\n');
  });

  it('reads UTF-16 without a mark when some characters have no zero byte, or have it on the other side', () => {
    // U+4E00 is "00 4E" in little endian, U+0100 is "00 01": their zero is where ASCII has its letter.
    const mixed = 'hostname sw1\ninterface Vlan10\n description \u4e00\u0100 b\u00e2timent \u6771\u4eac\n';

    expect(decodeConfigFile(utf16(mixed, true, false))).toBe(mixed);
    expect(decodeConfigFile(utf16(mixed, false, false))).toBe(mixed);
  });

  it('does not take a text in UTF-8 with a few zero bytes for UTF-16', () => {
    const damaged = bytes(...new TextEncoder().encode('hostname sw1\n'), 0, 0, 0, ...new TextEncoder().encode('interface Vlan10\n'));

    expect(cleanText(decodeConfigFile(damaged))).toBe('hostname sw1\ninterface Vlan10\n');
  });

  it('reads a file in the Windows western encoding when it is not valid UTF-8', () => {
    expect(decodeConfigFile(bytes(0x64, 0xe9, 0x70, 0xf4, 0x74))).toBe('dépôt');
  });

  it('accepts an ArrayBuffer and an empty file', () => {
    expect(decodeConfigFile(new TextEncoder().encode('hostname sw1').buffer as ArrayBuffer)).toBe('hostname sw1');
    expect(decodeConfigFile(new Uint8Array())).toBe('');
  });
});
