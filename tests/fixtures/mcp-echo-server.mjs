#!/usr/bin/env node
// 最小 MCP stdio server（测试 fixture）：行分隔 JSON-RPC 2.0
let buffer = '';

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: 'echo-fixture', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized') return; // 通知无响应
  if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'echo',
            description: 'Echo text back',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
            },
            annotations: { readOnlyHint: true },
          },
          {
            name: 'fail',
            description: 'Always returns an error result',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    });
    return;
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    if (name === 'echo') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `echo: ${args.text ?? ''}` }] } });
    } else if (name === 'fail') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'boom' }], isError: true } });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `unknown tool: ${name}` } });
    }
    return;
  }
  if (method === 'resources/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          { uri: 'file:///notes.txt', name: 'notes', description: '项目笔记', mimeType: 'text/plain' },
          { uri: 'file:///bin.dat', mimeType: 'application/octet-stream' },
        ],
      },
    });
    return;
  }
  if (method === 'resources/read') {
    const uri = params?.uri;
    if (uri === 'file:///notes.txt') {
      send({ jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'text/plain', text: 'hello resource' }] } });
    } else if (uri === 'file:///bin.dat') {
      send({ jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'application/octet-stream', blob: 'AQID' }] } });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32002, message: `resource not found: ${uri}` } });
    }
    return;
  }
  if (method === 'prompts/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        prompts: [
          {
            name: 'summarize',
            description: '总结给定主题',
            arguments: [{ name: 'topic', description: '主题', required: true }],
          },
        ],
      },
    });
    return;
  }
  if (method === 'prompts/get') {
    const name = params?.name;
    const args = params?.arguments || {};
    if (name === 'summarize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          description: 'summarize prompt',
          messages: [{ role: 'user', content: { type: 'text', text: `请总结 ${args.topic ?? ''}` } }],
        },
      });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown prompt: ${name}` } });
    }
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let idx = buffer.indexOf('\n'); idx !== -1; idx = buffer.indexOf('\n')) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch {
      /* ignore malformed input */
    }
  }
});
process.stdin.on('end', () => process.exit(0));
