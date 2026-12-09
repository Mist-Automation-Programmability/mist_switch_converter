/**
 * Reader for Junos configurations in "display set" form: one statement per line,
 * each with its full path.
 *
 *     set interfaces ge-0/0/1 description "Reception desk"
 *     set vlans USERS vlan-id 10
 *
 * The reader cuts the lines into words, drops what Junos itself would not apply
 * (deactivated statements) and brings in the statements of the configuration groups
 * that are applied to the whole configuration. It does not interpret the statements.
 *
 * A file can also be what was typed or pasted in configuration mode: its lines then
 * start with a prompt ("admin@ex1# set ..."), and it can delete what it set before.
 */
import { numberedLines, Statement } from './statement';

/** Words of a line. A quoted string is one word, without its quotes. */
export function splitQuotedWords(text: string): string[] {
  const words: string[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    words.push(match[1] !== undefined ? match[1].replace(/\\"/g, '"') : match[2]);
  }
  return words;
}

/** The prompt of the configuration mode, before a command that was typed: "admin@ex1# ", "{master:0}[edit] admin@ex1# ". */
const PROMPT = /^(\{[\w:-]+\})?(\[edit[^\]]*\])?\s*[\w.-]+@[\w.-]+[#>]\s*/;

export function withoutPrompt(line: string): string {
  return line.replace(PROMPT, '');
}

function startsWith(words: string[], path: string[]): boolean {
  return path.every((word, index) => words[index] === word);
}

/**
 * A list between brackets, as typed in configuration mode: "set a b [ x y ]" is
 * "set a b x" and "set a b y". "display set" never prints one, a pasted script can.
 */
function expandList(words: string[]): string[][] {
  if (words.length === 0) return [];
  const open = words.indexOf('[');
  if (open === -1 || words[words.length - 1] !== ']') return [words];
  const head = words.slice(0, open);
  return words.slice(open + 1, -1).map((value) => [...head, value]);
}

/**
 * The active statements of a file, without the word "set", in the order of the file.
 * The statements of applied groups come first, so that the statements of the
 * configuration itself, which Junos prefers, are read after them.
 */
export function readSetLines(text: string): Statement[] {
  let statements: Statement[] = [];
  let deactivated: string[][] = [];
  const samePath = (a: string[], b: string[]): boolean => a.length === b.length && startsWith(a, b);
  for (const line of numberedLines(text)) {
    const content = withoutPrompt(line.text.trim());
    const [command, ...path] = /^(set|deactivate|activate|delete) /.test(content) ? splitQuotedWords(content) : [];
    if (command === 'set') {
      for (const words of expandList(path)) statements.push({ words, text: content, line: line.line, children: [] });
    } else if (command === 'deactivate') {
      deactivated.push(path);
    } else if (command === 'activate') {
      deactivated = deactivated.filter((other) => !samePath(other, path));
    } else if (command === 'delete') {
      // In a script, "delete" removes what the lines above it set.
      statements = statements.filter((statement) => !startsWith(statement.words, path));
      deactivated = deactivated.filter((other) => !startsWith(other, path));
    }
  }
  const active = statements.filter((statement) => !deactivated.some((path) => startsWith(statement.words, path)));

  // "set groups <name> ..." holds statements that "set apply-groups <name>" adds to the configuration.
  // A group that nothing applies has no effect and is dropped. A statement with a wildcard
  // ("<ge-*>") stays as it is: the extractor reports it as not converted.
  const applied = active.filter((statement) => statement.words[0] === 'apply-groups').flatMap((statement) => statement.words.slice(1));
  const inherited: Statement[] = [];
  const own: Statement[] = [];
  for (const statement of active) {
    if (statement.words[0] === 'apply-groups') continue;
    if (statement.words[0] !== 'groups') own.push(statement);
    else if (!applied.includes(statement.words[1])) continue;
    else if (statement.words.some((word) => word.includes('<'))) own.push(statement);
    else inherited.push({ ...statement, words: statement.words.slice(2) });
  }
  return [...inherited, ...own];
}
