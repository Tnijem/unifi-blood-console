'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const { listModels, runSpeedtest, tokensPerSec, parseSseCompletion } = require('../collector/sources/lmstudio');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on('error', reject);
  });
}

function listen(server, port) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

describe('lmstudio helpers', () => {
  it('computes tokens/sec from known counts and timing', () => {
    assert.equal(tokensPerSec(10, 200), 50);
    assert.equal(tokensPerSec(8, 1000), 8);
    assert.equal(tokensPerSec(null, 1000), null);
    assert.equal(tokensPerSec(4, 0), null);
  });

  it('parses streaming completion token counts', () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"pon"}}]}',
      'data: {"choices":[{"delta":{"content":"g"}}]}',
      'data: {"usage":{"completion_tokens":2}}',
      'data: [DONE]',
      '',
    ].join('\n');
    const parsed = parseSseCompletion(sse);
    assert.equal(parsed.content, 'pong');
    assert.equal(parsed.completionTokens, 2);
  });
});

describe('lmstudio mock server', () => {
  let server;
  let port;
  let hangServer;
  let hangPort;

  before(async () => {
    port = await freePort();
    server = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.headers['x-empty'] === '1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/v1/models') {
        const empty = server.emptyModels;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: empty ? [] : [{ id: 'lab-llm-small', object: 'model', owned_by: 'local' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"pong"}}]}\n\n');
          res.write('data: {"usage":{"completion_tokens":4}}\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await listen(server, port);

    hangPort = await freePort();
    hangServer = http.createServer(() => {
      /* never respond: client timeout */
    });
    await listen(hangServer, hangPort);
  });

  after(async () => {
    if (server) await close(server);
    if (hangServer) await close(hangServer);
  });

  it('lists models from the mock OpenAI-compatible server', async () => {
    server.emptyModels = false;
    const body = await listModels({ lmStudioBaseUrl: 'http://127.0.0.1:' + port + '/v1' });
    assert.equal(body.available, true);
    assert.equal(body.models[0].id, 'lab-llm-small');
  });

  it('reports no models loaded', async () => {
    server.emptyModels = true;
    const body = await listModels({ lmStudioBaseUrl: 'http://127.0.0.1:' + port + '/v1' });
    server.emptyModels = false;
    assert.equal(body.models.length, 0);
    assert.equal(body.available, false);
    assert.match(body.reason, /No models loaded/);
  });

  it('validates tokens/sec math against known streamed token counts', async () => {
    const result = await runSpeedtest({ lmStudioBaseUrl: 'http://127.0.0.1:' + port + '/v1' }, 'lab-llm-small');
    assert.equal(result.available, true);
    assert.equal(result.completionTokens, 4);
    assert.ok(result.elapsedMs > 0);
    const expected = tokensPerSec(4, result.elapsedMs);
    assert.equal(result.tokPerSec, expected);
    assert.equal(result.preview, 'pong');
  });

  it('times out against a hung host', async () => {
    const body = await listModels({
      lmStudioBaseUrl: 'http://127.0.0.1:' + hangPort + '/v1',
      lmStudioTimeoutMs: 200,
    });
    assert.equal(body.available, false);
    assert.match(String(body.reason), /timed out|timeout/i);
  });

  it('reports an unreachable host', async () => {
    const closed = await freePort();
    const body = await listModels({
      lmStudioBaseUrl: 'http://127.0.0.1:' + closed + '/v1',
      lmStudioTimeoutMs: 500,
    });
    assert.equal(body.available, false);
    assert.match(String(body.reason), /unreachable|ECONNREFUSED|request failed/i);
  });
});
