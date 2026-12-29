import { describe, it, expect } from 'vitest';
import { projectSdkConfigForLog } from './sdk-config-log.js';

/**
 * The projection is the only thing the `[agent] adapter ready` log line carries
 * from the library-owned `sdkConfig`, which holds the whole host env and a
 * decrypted API key. It must be an allow-list: anything not named is dropped.
 */
describe('projectSdkConfigForLog', () => {
  const ALLOWED_OUTPUT_KEYS = new Set([
    'model',
    'fallbackModel',
    'cwd',
    'permissionMode',
    'maxTurns',
    'maxThinkingTokens',
    'effort',
    'resume',
    'sessionId',
    'continue',
    'architecture',
    'adapter',
    'allowedTools',
    'disallowedTools',
    'additionalDirectories',
    'mcpServerNames',
    'agentNames',
    'customEnvKeys',
    'systemPromptLength',
  ]);

  const leakyConfig = () => ({
    model: 'claude-x',
    cwd: '/w',
    permissionMode: 'dontAsk',
    maxTurns: 12,
    maxThinkingTokens: 4096,
    resume: 'session-123',
    allowedTools: ['Read', 'Grep'],
    disallowedTools: ['Bash'],
    additionalDirectories: ['/extra'],
    systemPrompt: 'You are a helpful agent.',
    env: {
      DATABASE_URL: 'postgres://u:pw-db-secret@h/db',
      GH_PAT: 'ghp_gh-secret',
      OPENAI_KEY: 'sk-openai-secret',
      PATH: '/usr/bin',
    },
    custom_env: { ZED: 'z-secret', ANTHROPIC_API_KEY: 'sk-ant-super-secret' },
    mcpServers: {
      zeta: { command: 'node', args: ['z.js'] },
      c4s: { command: 'node', env: { TOKEN: 'mcp-secret' } },
    },
    agents: { reviewer: { prompt: 'agent-prompt-secret' }, author: { prompt: 'x' } },
    somethingNew: { nested: 'future-secret' },
  });

  it('emits only allow-listed keys with the expected diagnosis', () => {
    const out = projectSdkConfigForLog(leakyConfig());
    for (const key of Object.keys(out)) expect(ALLOWED_OUTPUT_KEYS.has(key), key).toBe(true);
    expect(out).toEqual({
      model: 'claude-x',
      cwd: '/w',
      permissionMode: 'dontAsk',
      maxTurns: 12,
      maxThinkingTokens: 4096,
      resume: 'session-123',
      allowedTools: ['Read', 'Grep'],
      disallowedTools: ['Bash'],
      additionalDirectories: ['/extra'],
      systemPromptLength: 'You are a helpful agent.'.length,
      customEnvKeys: ['ANTHROPIC_API_KEY', 'ZED'],
      mcpServerNames: ['c4s', 'zeta'],
      agentNames: ['author', 'reviewer'],
    });
  });

  it('returns a new object, not the input', () => {
    const input = leakyConfig();
    expect(projectSdkConfigForLog(input)).not.toBe(input);
  });

  it('drops unknown and future keys', () => {
    const out = projectSdkConfigForLog({ model: 'm', somethingNew: { nested: 'future-secret' }, extra: 1 });
    expect(out).toEqual({ model: 'm' });
    expect(JSON.stringify(out)).not.toContain('future-secret');
  });

  it('never carries host env values or names', () => {
    const serialized = JSON.stringify(projectSdkConfigForLog(leakyConfig()));
    for (const needle of [
      'pw-db-secret',
      'ghp_gh-secret',
      'sk-openai-secret',
      'sk-ant-super-secret',
      'z-secret',
      'mcp-secret',
      'agent-prompt-secret',
      'future-secret',
      'DATABASE_URL',
      'GH_PAT',
      'OPENAI_KEY',
      'PATH',
      '/usr/bin',
      'You are a helpful agent.',
    ]) {
      expect(serialized, needle).not.toContain(needle);
    }
    expect(projectSdkConfigForLog(leakyConfig())).not.toHaveProperty('env');
  });

  it('reduces custom_env to its sorted variable names', () => {
    const out = projectSdkConfigForLog({ custom_env: { B: 'b-value', A: 'a-value', C: 'c-value' } });
    expect(out).toEqual({ customEnvKeys: ['A', 'B', 'C'] });
  });

  it('reduces mcpServers to its sorted server names', () => {
    const out = projectSdkConfigForLog({
      mcpServers: { b: { command: 'x', headers: { Authorization: 'Bearer h' } }, a: { url: 'http://a' } },
    });
    expect(out).toEqual({ mcpServerNames: ['a', 'b'] });
  });

  it('drops non-string array elements and non-scalar scalar fields', () => {
    const out = projectSdkConfigForLog({
      allowedTools: ['Read', 1, null, { name: 'x' }, ['y'], 'Write'],
      disallowedTools: 'Bash',
      model: { id: 'claude-x' },
      maxTurns: '5',
    });
    expect(out).toEqual({ allowedTools: ['Read', 'Write'], maxTurns: '5' });
  });

  it('returns {} for null, undefined, string, number and array input without throwing', () => {
    expect(projectSdkConfigForLog(null)).toEqual({});
    expect(projectSdkConfigForLog(undefined)).toEqual({});
    expect(projectSdkConfigForLog('model=claude-x')).toEqual({});
    expect(projectSdkConfigForLog(42)).toEqual({});
    expect(projectSdkConfigForLog([{ model: 'claude-x' }])).toEqual({});
  });

  it('handles cyclic input without throwing', () => {
    const cyclic: Record<string, unknown> = { model: 'claude-x' };
    cyclic.self = cyclic;
    cyclic.mcpServers = { loop: cyclic };
    cyclic.env = cyclic;
    let out: Record<string, unknown> = {};
    expect(() => {
      out = projectSdkConfigForLog(cyclic);
    }).not.toThrow();
    expect(out).toEqual({ model: 'claude-x', mcpServerNames: ['loop'] });
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  it('survives a throwing getter on an allow-listed field', () => {
    const hostile = Object.defineProperty({ cwd: '/w' }, 'model', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect(projectSdkConfigForLog(hostile)).toEqual({ cwd: '/w' });
  });
});
