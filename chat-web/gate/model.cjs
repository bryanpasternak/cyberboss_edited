'use strict';
const path = require('node:path'),
  os = require('node:os');
const { AsyncLocalStorage } = require('node:async_hooks');
const { GptBackend } = require('../../src/adapters/backend/gpt');
const { configureNetwork } = require('./network.cjs');
const { loadOpening } = require('./opening.cjs');

// Only forward assistant text parts. Never forward raw SSE, reasoning or metadata.
async function completedResponse(body, emit) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  const allowed = new Set();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      if (pending.length > 3_000_000) throw Error('event too large');
      const blocks = pending.split(/\r?\n\r?\n/);
      pending = blocks.pop();
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (!data || data === '[DONE]') continue;
        const event = JSON.parse(data);
        if (event.type === 'response.output_item.added') {
          const i = event.item;
          if (i?.type === 'message' && i.role === 'assistant' && i.phase !== 'commentary' && i.id)
            allowed.add(i.id);
        }
        if (
          event.type === 'response.output_text.delta' &&
          allowed.has(event.item_id) &&
          typeof event.delta === 'string'
        )
          emit(event.delta);
        if (
          ['response.completed', 'response.incomplete', 'response.failed'].includes(event.type) &&
          event.response
        )
          return event.response;
        if (event.type === 'error') throw Error('stream failed');
      }
    }
    throw Error('stream interrupted');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function createModel({ stateDir, scopeId, opening = loadOpening(), fetcher, fixtureKey }) {
  if (!fetcher) {
    configureNetwork();
    fetcher = globalThis.fetch;
  }
  const stream = new AsyncLocalStorage();
  class WebBackend extends GptBackend {
    persona() {
      return stream.getStore()?.openingText ?? opening.text;
    }
  }
  const gpt = new WebBackend(
    {
      stateDir,
      handoffGptPersonaEnabled: false,
      handoffGptApiKey: fixtureKey || process.env.CYBERBOSS_HANDOFF_GPT_API_KEY?.trim(),
      handoffGptKeyFile:
        process.env.CYBERBOSS_HANDOFF_GPT_KEY_FILE ||
        path.join(os.homedir(), '.cyberboss', 'backend-secrets', 'gpt.dpapi'),
    },
    {
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        if (
          url !== 'https://api.openai.com/v1/responses' ||
          body.store !== false ||
          body.tools.length ||
          body.input[0].role !== 'developer'
        )
          throw Error('unexpected endpoint or payload');
        // Only a trusted host can supply a complete opening. Browser settings
        // select the preloaded variant, never raw developer text.
        if (opening.complete === true) {
          const text = stream.getStore()?.openingText;
          if (!text || body.input[0].content?.[0]?.type !== 'input_text') throw Error('missing opening');
          body.input[0].content[0].text = text;
        }
        body.stream = true;
        const response = await fetcher(url, { ...init, body: JSON.stringify(body) });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          return response;
        }
        if (!response.headers.get('content-type')?.includes('text/event-stream')) return response;
        const push = stream.getStore().emit;
        return { ok: true, json: () => completedResponse(response.body, push) };
      },
    },
  );
  const options = { ...gpt.contextDefaults, summaries: false, rollAt: undefined, batchSize: undefined };
  // Reserve room for the current text, base instructions and protocol envelope.
  options.maxHistoryBytes = Math.min(
    options.maxHistoryBytes,
    options.maxRequestBytes - Buffer.byteLength(JSON.stringify(opening.text)) - 16384,
  );
  if (options.maxHistoryBytes < 1024) throw Error('Chat context exceeds the request budget.');
  gpt.prepare({ options });
  return {
    model: gpt.model,
    maxHistoryBytes: gpt.contextDefaults.maxHistoryBytes,
    usage() {
      return gpt.client.usageText(scopeId);
    },
    async reply({ history, text, createdAt, emit, modules = {} }) {
      const signal = AbortSignal.timeout(150000);
      const openingText = modules.legacy === false ? opening.personaOnly || '' : opening.text;
      const additions = { memories: modules.memories || [], summaries: modules.summaries || [] };
      const extra = Buffer.byteLength(JSON.stringify(JSON.stringify(additions)));
      const turnOptions = {
        ...options,
        effort: modules.effort || options.effort,
        maxHistoryBytes: Math.min(
          options.maxHistoryBytes,
          options.maxRequestBytes - Buffer.byteLength(JSON.stringify(openingText)) - extra - 16384,
        ),
      };
      if (turnOptions.maxHistoryBytes < 1024) throw Error('Selected context exceeds request budget');
      const context = await gpt.buildContext({
        backendId: 'gpt',
        scopeId,
        history,
        selectedAt: 0,
        signal,
        options: turnOptions,
      });
      Object.assign(context, additions);
      // Keep complete turns when the byte window cuts through an old pair.
      if (context.messages[0]?.role === 'assistant') context.messages.shift();
      const input = [{ kind: 'message', role: 'user', text, createdAt }];
      let reply;
      await stream.run({ emit, openingText }, () =>
        gpt.sendTurn({
          scopeId,
          context,
          input,
          signal,
          onEvent: (event) => {
            reply = event.text;
          },
        }),
      );
      if (!reply?.trim()) throw Error('Missing final text');
      return reply;
    },
  };
}
module.exports = { createModel, completedResponse };
