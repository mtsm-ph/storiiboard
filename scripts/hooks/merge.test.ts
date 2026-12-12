import { describe, expect, it } from 'vitest';
import { check } from './merge';
import { decide, type Tool } from './shell';

const call = (command: string, tool: Tool = 'Bash', subagent = true): string | null => check({ tool, command, subagent });

describe('merge.ts', () => {
  it.each([
    'gh pr merge 12 --squash',
    'gh pr merge --merge 12',
    'gh -R someone/harbor-lights pr merge 12',
    'gh api repos/someone/harbor-lights/pulls/12/merge',
    'gh api -X PUT repos/someone/harbor-lights/pulls/12/merge',
    'gh api repos/someone/harbor-lights/merges -f base=main -f head=feat/x',
    'gh api --method PUT repos/someone/harbor-lights/pulls/12',
    'gh api -XPUT repos/someone/harbor-lights/pulls/12/update-branch',
    'gh api --method=put /repos/someone/harbor-lights/pulls/12',
    'git merge feat/x',
    'git push origin feat/x',
    'git push',
    'git rebase main',
    'git -C C:/Users/robin/harbor-lights push',
    'git status && git push',
    'cmd /c "git merge main"',
    'bash -c "gh pr merge 12"',
    'timeout 60 git push',
    'env GH_PROMPT_DISABLED=1 gh pr merge 12',
    'nice -n 5 git rebase main',
    'time git merge feat/x',
    'command git push',
  ])('refuses %s from a subagent, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toMatch(/^Refused by scripts\/hooks\/merge\.ts: /);
  });

  it.each([
    'gh pr view 12',
    'gh pr list',
    'gh api repos/someone/harbor-lights/pulls/12',
    'gh api repos/someone/harbor-lights/pulls/12/files',
    'git merge-base HEAD origin/main',
    'git log --merges',
    'git status',
  ])('lets %s through from a subagent', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
  });

  it.each([
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
    "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
    'git ls-remote . | xargs git push',
    "find . -maxdepth 0 -exec git push origin HEAD \\;",
  ])('round 1: refuses %s from a subagent', (command) => {
    expect(call(command, 'Bash')).toMatch(/^Refused by scripts\/hooks\/merge\.ts: /);
  });

  it('round 1: lets a read-only graphql query through', () => {
    expect(call("gh api graphql -f query='query { viewer { login } }'", 'Bash')).toBeNull();
  });

  it('lets the main session merge, push and rebase', () => {
    for (const command of ['gh pr merge 12 --squash', 'git push origin feat/x', 'git rebase main', 'git merge main']) {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool, false)).toBeNull();
    }
  });

  it('fails closed', () => {
    const sub = (command: unknown): string => JSON.stringify({ tool_name: 'PowerShell', tool_input: { command }, agent_id: 'a1' });
    expect(decide('not json', check, 'merge.ts').code).toBe(2);
    expect(decide(JSON.stringify({ tool_name: 'PowerShell', agent_id: 'a1' }), check, 'merge.ts').code).toBe(2);
    expect(decide(sub(true), check, 'merge.ts').code).toBe(2);
    expect(decide(sub('powershell -EncodedCommand ==='), check, 'merge.ts').code).toBe(2);
    expect(decide(sub('git status'), check, 'merge.ts')).toEqual({ code: 0, stderr: '' });
  });
});
