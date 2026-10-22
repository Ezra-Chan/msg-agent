'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { MODEL_SOURCE, PROVIDER_PROTOCOL } = require('../lib/model-config');
const { JOYCODE_PROTOCOL } = require('../lib/joycode-gateway');

test.beforeEach(() => {
  mock.method(require('../lib/joycode-gateway'), 'readJoyCodeState', () => ({
    jdhLoginInfo: { ptKey: 'test-token', loginType: 'ERP', base_url: 'https://fake-gateway.invalid' },
  }));
});

test.afterEach(() => {
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/dispatcher')];
  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
});

for (const scenario of [
  { model: 'GPT-6 Sol', protocol: PROVIDER_PROTOCOL.OPENAI_RESPONSES, gatewayProtocol: JOYCODE_PROTOCOL.RESPONSES },
  { model: 'Kimi-K3-jcloud', protocol: PROVIDER_PROTOCOL.OPENAI_CHAT, gatewayProtocol: JOYCODE_PROTOCOL.CHAT },
  { model: 'Claude-Opus-5-hq', protocol: PROVIDER_PROTOCOL.OPENAI_RESPONSES, gatewayProtocol: JOYCODE_PROTOCOL.ANTHROPIC },
  { model: 'custom-anthropic', protocol: PROVIDER_PROTOCOL.ANTHROPIC, gatewayProtocol: JOYCODE_PROTOCOL.ANTHROPIC },
]) {
  test(`Claude 使用 JoyCode ${scenario.model} 时按目标模型协议完成工具往返`, async () => {
    const provider = {
      id: 'joycode_gateway', source: MODEL_SOURCE.JOYCODE_GATEWAY,
      protocol: PROVIDER_PROTOCOL.OPENAI_RESPONSES, baseUrl: 'http://127.0.0.1:0/v1',
    };
    mock.method(require('../app/config'), 'loadConfig', () => ({
      headroom: { enabled: false },
      modelProviders: [provider],
      modelCatalog: { claude: { models: [{
        value: 'opus', target: scenario.model, provider: provider.id,
        protocol: scenario.protocol, source: provider.source,
      }] } },
    }));

    const forwarded = [];
    mock.method(require('../lib/joycode-gateway'), 'createJoyCodeDesktopRequest', (body, requestId, protocol) => {
      forwarded.push({ body, protocol });
      return { url: 'https://fake-gateway.invalid/api', headers: {}, body };
    });
    const originalFetch = globalThis.fetch;
    mock.method(globalThis, 'fetch', (url, options) => {
      if (!String(url).includes('fake-gateway.invalid')) return originalFetch(url, options);
      const { protocol } = forwarded.at(-1);
      const toolTurn = forwarded.length === 1;
      let body;
      if (protocol === JOYCODE_PROTOCOL.RESPONSES) {
        body = { output: toolTurn
          ? [{ type: 'function_call', call_id: 'call_read', name: 'read_file', arguments: '{"path":"package.json"}' }]
          : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] };
      } else if (protocol === JOYCODE_PROTOCOL.CHAT) {
        body = { choices: [{ message: toolTurn
          ? { tool_calls: [{ id: 'call_read', type: 'function', function: { name: 'read_file', arguments: '{"path":"package.json"}' } }] }
          : { content: 'OK' } }] };
      } else {
        body = { role: 'assistant', content: toolTurn
          ? [{ type: 'tool_use', id: 'call_read', name: 'read_file', input: { path: 'package.json' } }]
          : [{ type: 'text', text: 'OK' }] };
      }
      return Promise.resolve(Response.json({ ...body, model: scenario.model }));
    });

    let claudeProvider;
    mock.method(require('../lib/claude'), 'callClaude', async (_prompt, options) => {
      claudeProvider = options.provider;
      assert.equal(options.model, scenario.model);
      assert.equal(claudeProvider.protocol, PROVIDER_PROTOCOL.ANTHROPIC);
      const payload = {
        model: options.model, stream: false, max_tokens: 1024,
        system: 'Read the requested file.',
        messages: [{ role: 'user', content: 'Read package.json' }],
        tools: [{ name: 'read_file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }],
      };
      const send = async () => {
        const response = await originalFetch(`${claudeProvider.baseUrl}/messages`, {
          method: 'POST', headers: { authorization: `Bearer ${claudeProvider.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
        });
        assert.equal(response.status, 200);
        return response.json();
      };
      const toolResponse = await send();
      assert.deepEqual(toolResponse.content, [{ type: 'tool_use', id: 'call_read', name: 'read_file', input: { path: 'package.json' } }]);
      payload.messages.push(
        { role: 'assistant', content: toolResponse.content },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_read', content: '{"name":"example"}' }] },
      );
      const finalResponse = await send();
      assert.deepEqual(finalResponse.content, [{ type: 'text', text: 'OK' }]);
      return { result: 'OK', isError: false };
    });
    delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
    delete require.cache[require.resolve('../lib/dispatcher')];
    const { callEngine } = require('../lib/dispatcher');
    const result = await callEngine('claude', 'Read package.json', { model: 'opus' });
    assert.equal(result.result, 'OK');
    assert.deepEqual(forwarded.map(request => request.protocol), [scenario.gatewayProtocol, scenario.gatewayProtocol]);
    const body = forwarded[1].body;
    assert.equal(body.model, scenario.model);
    if (scenario.gatewayProtocol === JOYCODE_PROTOCOL.RESPONSES) {
      assert.equal(body.instructions, 'Read the requested file.');
      assert.equal(body.tools[0].name, 'read_file');
      assert.deepEqual(body.input.at(-1), { type: 'function_call_output', call_id: 'call_read', output: '{"name":"example"}' });
    } else if (scenario.gatewayProtocol === JOYCODE_PROTOCOL.CHAT) {
      assert.equal(body.messages[0].role, 'system');
      assert.equal(body.tools[0].function.name, 'read_file');
      assert.deepEqual(body.messages.at(-1), { role: 'tool', tool_call_id: 'call_read', content: '{"name":"example"}' });
    } else {
      assert.equal(body.system, 'Read the requested file.');
      assert.equal(body.messages.at(-1).content[0].type, 'tool_result');
    }
    await assert.rejects(originalFetch(`${claudeProvider.baseUrl}/messages`));
  });
}
