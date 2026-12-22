import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resolveProvider } from './providers.js';

describe('resolveProvider', () => {
  it('routes sonnet/opus to the claude CLI tool with no API key required', () => {
    assert.deepEqual(resolveProvider('sonnet', {}), { tool: 'claude', claudeModel: 'sonnet' });
    assert.deepEqual(resolveProvider('opus', {}), { tool: 'claude', claudeModel: 'opus' });
  });

  it('routes haiku to the claude CLI too, with no API key and no OpenAI-compatible config', () => {
    assert.deepEqual(resolveProvider('haiku', {}), { tool: 'claude', claudeModel: 'haiku' });
    // an unrelated provider key in the environment changes nothing for it
    assert.deepEqual(resolveProvider('haiku', { OPENAI_API_KEY: 'k' }), { tool: 'claude', claudeModel: 'haiku' });
  });

  it('throws a clear error when the required API key is missing', () => {
    assert.throws(() => resolveProvider('deepseek', {}), /DEEPSEEK_API_KEY/);
    assert.throws(() => resolveProvider('qwen', {}), /QWEN_API_KEY/);
  });

  it('runs gpt through Codex on the ChatGPT plan: never an API key, from the environment or from bridge', () => {
    assert.deepEqual(resolveProvider('gpt', {}), { tool: 'codex' });
    assert.deepEqual(resolveProvider('gpt', { OPENAI_API_KEY: 'sk-x' }), { tool: 'codex' });
    assert.deepEqual(resolveProvider('gpt', {}, { apiKey: 'sk-stored' }), { tool: 'codex' });
    assert.deepEqual(resolveProvider('codex', {}), { tool: 'codex' });
  });

  it('resolves deepseek to its own defaults', () => {
    const config = resolveProvider('deepseek', { DEEPSEEK_API_KEY: 'ds-x' });
    assert.deepEqual(config, {
      tool: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'ds-x',
      model: 'deepseek-chat',
    });
  });

  it('resolves qwen to the DashScope OpenAI-compatible endpoint', () => {
    const config = resolveProvider('qwen', { QWEN_API_KEY: 'qw-x' });
    assert.deepEqual(config, {
      tool: 'openai-compatible',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'qw-x',
      model: 'qwen-plus',
    });
  });

  it('honors base-url and model overrides', () => {
    const config = resolveProvider('deepseek', {
      DEEPSEEK_API_KEY: 'sk-x',
      DEEPSEEK_BASE_URL: 'https://proxy.example.com/v1',
      DEEPSEEK_MODEL: 'deepseek-reasoner',
    });
    assert.equal(config.tool === 'openai-compatible' && config.baseUrl, 'https://proxy.example.com/v1');
    assert.equal(config.tool === 'openai-compatible' && config.model, 'deepseek-reasoner');
  });

  it('treats empty/whitespace base URL and model as unset for every provider', () => {
    const cases = [
      ['deepseek', 'DEEPSEEK', 'https://api.deepseek.com/v1', 'deepseek-chat'],
      ['qwen', 'QWEN', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
    ] as const;
    for (const [model, prefix, baseUrl, defaultModel] of cases) {
      for (const blank of ['', '   ']) {
        const config = resolveProvider(model, {
          [`${prefix}_API_KEY`]: 'k',
          [`${prefix}_BASE_URL`]: blank,
          [`${prefix}_MODEL`]: blank,
        });
        assert.deepEqual(config, { tool: 'openai-compatible', baseUrl, apiKey: 'k', model: defaultModel });
      }
    }
  });

  it('treats an empty or whitespace-only API key as unset', () => {
    assert.throws(() => resolveProvider('deepseek', { DEEPSEEK_API_KEY: '' }), /No API key for the "deepseek" model/);
    assert.throws(() => resolveProvider('deepseek', { DEEPSEEK_API_KEY: '   ' }), /No API key for the "deepseek" model/);
  });

  it('trims explicit values', () => {
    const config = resolveProvider('deepseek', {
      DEEPSEEK_API_KEY: '  sk-x\n',
      DEEPSEEK_BASE_URL: ' https://proxy.example.com/v1 ',
      DEEPSEEK_MODEL: ' deepseek-reasoner ',
    });
    assert.deepEqual(config, {
      tool: 'openai-compatible',
      baseUrl: 'https://proxy.example.com/v1',
      apiKey: 'sk-x',
      model: 'deepseek-reasoner',
    });
  });
});

describe('resolveProvider with a key stored in bridge', () => {
  it('uses the key bridge handed over — nothing needs to be set in the environment', () => {
    const config = resolveProvider('deepseek', {}, { apiKey: 'sk-stored' });

    assert.deepEqual(config, {
      tool: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-stored',
      model: 'deepseek-chat',
    });
  });

  it('takes the endpoint and model from the stored key when it has them', () => {
    const config = resolveProvider('deepseek', {}, { apiKey: 'sk-d', baseUrl: 'https://gw.example/v1', model: 'deepseek-reasoner' });

    assert.deepEqual(config, {
      tool: 'openai-compatible',
      baseUrl: 'https://gw.example/v1',
      apiKey: 'sk-d',
      model: 'deepseek-reasoner',
    });
  });

  it('the stored key wins over the environment’s, but an endpoint it does not set falls back to the environment', () => {
    const config = resolveProvider('qwen', { QWEN_API_KEY: 'env-key', QWEN_BASE_URL: 'https://env.example/v1' }, { apiKey: 'stored-key' });

    assert.equal(config.tool === 'openai-compatible' && config.apiKey, 'stored-key');
    assert.equal(config.tool === 'openai-compatible' && config.baseUrl, 'https://env.example/v1');
  });

  it('falls back to the environment when bridge sent none (a worker not moved to stored keys yet)', () => {
    const config = resolveProvider('deepseek', { DEEPSEEK_API_KEY: 'env-key' }, null);

    assert.equal(config.tool === 'openai-compatible' && config.apiKey, 'env-key');
  });

  it('a blank stored key does not count', () => {
    assert.throws(() => resolveProvider('deepseek', {}, { apiKey: '   ' }), /No API key for the "deepseek" model/);
  });

  it('says where to add a key when there is none anywhere', () => {
    assert.throws(() => resolveProvider('deepseek', {}), /Worker → Keys/);
  });

  it('Claude models never need a provider key', () => {
    assert.deepEqual(resolveProvider('sonnet', {}, { apiKey: 'ignored' }), { tool: 'claude', claudeModel: 'sonnet' });
  });

  describe('custom', () => {
    const stored = { apiKey: 'k', baseUrl: 'http://192.168.50.35:11434/v1/', model: 'qwen3-coder' };

    it('takes everything from the stored key: no defaults, no environment fallback', () => {
      assert.throws(() => resolveProvider('custom', { OPENAI_API_KEY: 'k' }), /stored key with an address and a model/);
      assert.throws(() => resolveProvider('custom', {}, { apiKey: 'k', baseUrl: 'http://x/v1' }), /stored key with an address and a model/);
    });

    it('resolves the key, trims a trailing slash and fills the defaults (bearer, auto, tools on)', () => {
      assert.deepEqual(resolveProvider('custom', {}, stored), {
        tool: 'openai-compatible',
        baseUrl: 'http://192.168.50.35:11434/v1',
        apiKey: 'k',
        model: 'qwen3-coder',
        route: 'auto',
        authScheme: 'bearer',
        supportsTools: true,
      });
    });

    it('carries the route, scheme, headers, timeout and tool support the key sets', () => {
      assert.deepEqual(
        resolveProvider('custom', {}, {
          ...stored,
          route: 'direct',
          authScheme: 'api-key',
          extraHeaders: { 'x-folder-id': 'b1g' },
          timeoutSec: 900,
          supportsTools: false,
        }),
        {
          tool: 'openai-compatible',
          baseUrl: 'http://192.168.50.35:11434/v1',
          apiKey: 'k',
          model: 'qwen3-coder',
          route: 'direct',
          authScheme: 'api-key',
          extraHeaders: { 'x-folder-id': 'b1g' },
          timeoutSec: 900,
          supportsTools: false,
        },
      );
    });

    it('carries the stream flag only when the key sets it', () => {
      assert.equal('stream' in resolveProvider('custom', {}, stored), false);
      assert.equal((resolveProvider('custom', {}, { ...stored, stream: true }) as { stream?: boolean }).stream, true);
    });

    it('carries the prices only when the key has them', () => {
      assert.equal('priceInPerMTok' in resolveProvider('custom', {}, stored), false);

      const priced = resolveProvider('custom', {}, { ...stored, priceInPerMTok: 0.5, priceOutPerMTok: null }) as { priceInPerMTok?: number; priceOutPerMTok?: number };

      assert.equal(priced.priceInPerMTok, 0.5);
      assert.equal('priceOutPerMTok' in priced, false);
    });

    it('lets a local server have no secret, but only when its scheme is none', () => {
      assert.equal(resolveProvider('custom', {}, { ...stored, apiKey: '', authScheme: 'none' }).tool, 'openai-compatible');
      assert.throws(() => resolveProvider('custom', {}, { ...stored, apiKey: '' }), /needs one/);
    });
  });
});
