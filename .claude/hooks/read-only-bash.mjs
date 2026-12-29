// PreToolUse hook for the spec-checker agent: allows Bash commands that only
// read, and blocks everything else.
//
// An allowlist, because a list of forbidden commands always misses one. A
// harmless command it does not recognise is refused; that is the right way to
// be wrong. Exit code 2 blocks the call and shows stderr to the agent.

import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// No `cd`, and no `git -C` below: git runs programs named in a repository's
// config, so it must only ever see this one.
const READERS = new Set([
  'cat',
  'grep',
  'head',
  'ls',
  'nl',
  'pwd',
  'tail',
  'wc',
]);
const GIT_READERS = new Set([
  'blame',
  'diff',
  'grep',
  'log',
  'ls-files',
  'ls-tree',
  'merge-base',
  'rev-parse',
  'show',
  'status',
]);

/** Splits a command line into simple commands, or throws if it cannot. */
function parse(command) {
  const commands = [[]];
  let word = null;
  let quote = null;
  const endWord = () => {
    if (word !== null) commands.at(-1).push(word);
    word = null;
  };
  // The only redirections that write no file.
  const text = command.replace(/(^|\s)2>(&1|\/dev\/null)(?=[\s;|&]|$)/g, '$1');
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
      continue;
    }
    // Any live $ is refused, not only the known expansions: bash also has old
    // forms such as $[...]. The exception is "foo$", where $ ends the string.
    const literal = quote === '"' && text[i + 1] === '"';
    if (c === '`' || (c === '$' && !literal)) {
      throw new Error('no substitutions or variables; use single quotes');
    }
    if (c === '\\') {
      i += 1;
      if (text[i] === '\n') throw new Error('no line continuations');
      // In double quotes the shell keeps a backslash it does not need.
      const keep = quote === '"' && !/["\\$`]/.test(text[i] ?? '');
      word = (word ?? '') + (keep ? '\\' : '') + (text[i] ?? '');
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else word += c;
      continue;
    }
    // The shell stops reading at a comment; this parser would not.
    if (c === '#' && word === null) throw new Error('no comments');
    if (c === "'" || c === '"') {
      quote = c;
      word ??= '';
    } else if (/[<>(){}]/.test(c)) {
      throw new Error(`no unquoted ${c}`);
    } else if (/[;|&\n]/.test(c)) {
      endWord();
      commands.push([]);
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word = (word ?? '') + c;
    }
  }
  if (quote !== null) throw new Error('unclosed quote');
  endWord();
  return commands.filter((words) => words.length > 0);
}

/** Why `command` is refused, or null when it only reads. */
export function refusal(command) {
  let commands;
  try {
    commands = parse(command);
  } catch (error) {
    return error.message;
  }
  for (const [name, ...args] of commands) {
    if (READERS.has(name)) continue;
    if (name === 'sed') {
      // Other sed scripts can write files or run commands.
      const [flag, script, ...files] = args;
      const reads =
        flag === '-n' &&
        /^\d+(,(\d+|\$))?p$/.test(script ?? '') &&
        files.every((file) => !file.startsWith('-'));
      if (reads) continue;
      return "sed only as: sed -n '10,20p' file";
    }
    if (name === 'git') {
      if (!GIT_READERS.has(args[0])) {
        return `git ${args[0] ?? ''} is not a read-only command`;
      }
      // --output writes a file; git grep -O runs a program. Git also accepts
      // shortened long options.
      if (args.some((arg) => /^--(ou|op)|^-[^-].*O|^-O/.test(arg))) {
        return 'no git option that writes a file or opens a program';
      }
      continue;
    }
    return `${name} is not on the read-only list`;
  }
  return null;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  // Any failure must block: other exit codes let the command run.
  try {
    const { tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
    const reason = refusal(input.command);
    if (reason !== null) {
      console.error(`Blocked, this agent is read-only: ${reason}.`);
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(`Blocked, could not check the command: ${error.message}`);
    process.exitCode = 2;
  }
}
