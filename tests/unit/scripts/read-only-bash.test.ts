// The hook that keeps the spec-checker agent read-only.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { refusal } from '../../../.claude/hooks/read-only-bash.mjs';

const HOOK = '.claude/hooks/read-only-bash.mjs';

describe('refusal', () => {
  it.each([
    'git diff main...HEAD -- lib/core',
    'git show main:tasks/backlog/m8.md | grep -n "M8-B06"',
    "grep -rnE '(foo|bar)$' lib && wc -l lib/a.ts",
    'grep -n "total$" a.ts',
    'grep -n "a\\.b" a.ts 2>/dev/null; ls 2>&1',
    "sed -n '10,20p' lib/a.ts",
    'cat a.ts\nhead -5 b.ts',
  ])('allows %s', (command) => {
    expect(refusal(command)).toBeNull();
  });

  it.each([
    'rm a.ts',
    'cat a.ts && rm a.ts',
    'cat a.ts\nrm a.ts',
    'cat a.ts & rm a.ts',
    'echo x > a.ts',
    'cat a.ts>b.ts',
    'cat a.ts 2>b.ts',
    'cat $(rm a.ts)',
    'cat "$(rm a.ts)"',
    'cat `rm a.ts`',
    'cat "$[a[\\$(rm a.ts)]]"',
    'cat $[1+1]',
    'cat $$',
    'cat "a$/b"',
    'cat <(rm a.ts)',
    '(rm a.ts)',
    "cat a.ts # '\nrm a.ts '",
    "sed -i 's/a/b/' a.ts",
    "sed -n 'w b.ts' a.ts",
    "sed -n '1p' -i a.ts",
    'git commit -am x',
    'git -C sub status',
    'git --git-dir=sub status',
    'cd sub && git status',
    'git restore a.ts',
    'git -c alias.log=!rm log',
    'git diff --output=a.ts',
    'git diff --outp=a.ts',
    'git diff "--out"put=a.ts',
    'git diff --o\\\nutput=a.ts',
    'git diff --out{put,}=a.ts',
    'git grep -O x',
    'git grep -nOvim x',
    'git grep -1Ovim x',
    'X=1 rm a.ts',
    'npx prettier --write .',
    'node -e 1',
    "cat 'a.ts",
  ])('refuses %j', (command) => {
    expect(refusal(command)).not.toBeNull();
  });
});

describe('as a hook', () => {
  const run = (input: string, hook = HOOK) =>
    spawnSync(process.execPath, [hook], { input, encoding: 'utf8' });

  it('exits 0 to allow and 2 to block', () => {
    const call = (command: string) =>
      run(JSON.stringify({ tool_input: { command } })).status;
    expect(call('git status')).toBe(0);
    expect(call('rm a.ts')).toBe(2);
  });

  it('still blocks when the project is opened through a symlink', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hook-'));
    try {
      const link = join(dir, 'project');
      symlinkSync(resolve('.'), link);
      const input = JSON.stringify({ tool_input: { command: 'rm a.ts' } });
      expect(run(input, join(link, HOOK)).status).toBe(2);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it.each(['', 'not json', '{}', '{"tool_input":{}}'])(
    'blocks input it cannot read: %j',
    (input) => {
      expect(run(input).status).toBe(2);
    },
  );
});
