import { jest } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const queryMock = jest.fn();
jest.unstable_mockModule('@anthropic-ai/claude-agent-sdk', () => ({ query: queryMock }));
jest.unstable_mockModule('../../../config/claudeAi.ts', () => ({ CLAUDE_API_KEY: 'test-key' }));

const { runCodingAgent } = await import('../../codingAgent/codingAgent.js');
const { default: frontendAgent } = await import('../../codingAgent/subagents/frontendAgent.js');
const { default: backendAgent } = await import('../../codingAgent/subagents/backendAgent.js');

// Simulate the SDK message stream without calling the real API.
async function* createMessageStream(messages = []) {
  yield* messages;
}

describe('Coding Agent', () => {
  let logSpy;

  beforeEach(() => {
    queryMock.mockReset().mockImplementation(() => createMessageStream());
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(['', ' \n\t '])('should reject an empty plan %j before calling the SDK', async (plan) => {
    await expect(runCodingAgent(plan)).rejects.toThrow('Missing Implementation plan');
    expect(queryMock).not.toHaveBeenCalled();
  });

  it('should pass the implementation plan to the Claude Agent SDK', async () => {
    await runCodingAgent(' \nImplement login\n ');
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(queryMock).toHaveBeenCalledWith({
      prompt: 'Implement the following implementation plan:\n\nImplement login',
      options: expect.any(Object),
    });
  });

  it('should use the correct agent configuration', async () => {
    await runCodingAgent('Implement login');
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        model: 'claude-sonnet-5-5',
        env: expect.objectContaining({ ANTHROPIC_API_KEY: 'test-key' }),
        tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Agent'],
        allowedTools: ['Read', 'Glob', 'Grep', 'Agent'],
        permissionMode: 'acceptEdits',
        systemPrompt: expect.stringContaining('Implement the supplied plan by making actual code changes.'),
      }),
    }));
  });

  it('should register frontend and backend subagents', async () => {
    await runCodingAgent('Implement login');
    const { agents } = queryMock.mock.calls[0][0].options;
    expect(agents).toEqual({
      'frontend-agent': frontendAgent,
      'backend-agent': backendAgent,
    });
  });

  it('should return the result on successful execution', async () => {
    const result = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Implemented login and validated the changes.',
    };
    queryMock.mockReturnValue(createMessageStream([
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Working on login' }] } },
      result,
    ]));
    await expect(runCodingAgent('Implement login')).resolves.toBe(result);
  });

  it('should return undefined when the stream has no result', async () => {
    await expect(runCodingAgent('Implement login')).resolves.toBeUndefined();
  });

  it('should log assistant text, tool names and results while ignoring other messages', async () => {
    queryMock.mockReturnValue(createMessageStream([
      { type: 'system', subtype: 'init' },
      { type: 'assistant', message: { content: [
        { type: 'text', text: 'Implementing login' },
        { type: 'tool_use', name: 'Agent' },
        { type: 'thinking', thinking: 'internal' },
      ] } },
      { type: 'assistant', message: {} },
      { type: 'result', subtype: 'success' },
    ]));
    await runCodingAgent('Implement login');
    expect(logSpy.mock.calls).toEqual([
      ['Implementing login'], ['Tool: Agent'], ['Done: success'],
    ]);
  });

  it('should propagate SDK invocation errors', async () => {
    const error = new Error('SDK unavailable');
    queryMock.mockImplementation(() => { throw error; });
    await expect(runCodingAgent('Implement login')).rejects.toBe(error);
  });

  it('should propagate errors while reading the SDK stream', async () => {
    const error = new Error('Stream interrupted');
    queryMock.mockReturnValue((async function* () { throw error; })());
    await expect(runCodingAgent('Implement login')).rejects.toBe(error);
  });
});
