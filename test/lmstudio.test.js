'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const { listModels, runSpeedtest, tokensPerSec } = require('../collector/sources/lmstudio');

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

function startMock(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        server,
        baseUrl: 'http://127.0.0.1:' + port + '/v1',
        port,
      });
    });
  });
}

describe('LM Studio client against local OpenAI-compatible mock', () => {
  it('tokensPerSec math', () => {
    assert.equal(tokensPerSec(100, 2000), 50);
    assert.equal(tokensPerSec(0, 1000), 0);
    assert.equal(tokensPerSec(10, 0), null);
    assert.equal(tokensPerSec(null, 1000), null);
  });

  it('streaming completion computes tokens/sec from usage', async () => {
    const mock = await startMock((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'demo-model', object: 'model', owned_by: 'lab' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"world"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{}}],"usage":{"completion_tokens":40}}\n\n');
        res.write('data: [DONE]\n\n');
        // Hold ~200ms so elapsedMs is measurable
        setTimeout(() => res.end(), 200);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    try {
      const models = await listModels({ lmStudioBaseUrl: mock.baseUrl });
      assert.equal(models.available, true);
      assert.equal(models.models[0].id, 'demo-model');

      const result = await runSpeedtest({ lmStudioBaseUrl: mock.baseUrl, lmStudioTimeoutMs: 5000 }, 'demo-model');
      assert.equal(result.available, true);
      const rate = result.tokPerSec ?? result.tokensPerSec;
      assert.ok(rate > 0, 'expected positive tokens/sec, got ' + rate);
      assert.ok(result.elapsedMs >= 150);
      assert.equal(result.completionTokens, 40);
    } finally {
      await new Promise((resolve) => mock.server.close(resolve));
    }
  });

  it('reports no models loaded', async () => {
    const mock = await startMock((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
    });
    try {
      const models = await listModels({ lmStudioBaseUrl: mock.baseUrl });
      assert.equal(models.configured, true);
      assert.equal(models.available, false);
      assert.match(models.reason || '', /no models/i);
    } finally {
      await new Promise((resolve) => mock.server.close(resolve));
    }
  });

  it('times out a hanging speedtest', async () => {
    const mock = await startMock((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'slow-model' }] }));
        return;
      }
      // Never respond
    });
    try {
      const result = await runSpeedtest({ lmStudioBaseUrl: mock.baseUrl, lmStudioTimeoutMs: 250 }, 'slow-model');
      assert.equal(result.available, false);
      assert.match(String(result.reason || result.error || ''), /timeout|timed out|abort|hang|exceed/i);
    } finally {
      await new Promise((resolve) => mock.server.close(resolve));
    }
  });

  it('handles unreachable host', async () => {
    const port = await freePort();
    const models = await listModels({
      lmStudioBaseUrl: 'http://127.0.0.1:' + port + '/v1',
      lmStudioTimeoutMs: 400,
    });
    assert.equal(models.configured, true);
    assert.equal(models.available, false);
    assert.match(models.reason || '', /unreachable|ECONNREFUSED|connect/i);

    const speed = await runSpeedtest({
      lmStudioBaseUrl: 'http://127.0.0.1:' + port + '/v1',
      lmStudioTimeoutMs: 400,
    }, 'any');
    assert.equal(speed.available, false);
    assert.match(String(speed.reason || speed.error || ''), /unreachable|ECONNREFUSED|connect|refused|fail/i);
  });
});
