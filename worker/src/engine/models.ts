// The API engine's model calls (task 34): every call goes through Cloudflare AI Gateway, using each provider's own API
// (Anthropic's Messages API for Claude), so Claude keeps prompt caching, thinking and its own tools. AI Gateway logs
// each call with its tokens and cost; the engine also keeps its own cost log (engine_calls) with the gateway's log id.
//
// Providers: 'anthropic' (Claude, paid from the Max plan's monthly API credits) and 'mock' (a fixed answer from the
// job itself, no network and no cost: used on the test stage until the gateway is set up, on PR checks, and by tests).
// Other providers (Gemini, DeepSeek) are added here for the model trials, after Danang.

import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../env.ts';
import type { ModelRow, Usage } from './store.ts';

/** What a job asks the model for. */
export interface ModelRequest {
  system: string;
  messages: Anthropic.MessageParam[];
  /** A JSON schema: the answer must be JSON in this shape (structured outputs). */
  schema?: Record<string, unknown>;
  /** The answer the mock model gives (same shape as the schema asks for). */
  mock: () => unknown;
}

export interface ModelAnswer {
  text: string;
  /** The parsed JSON when a schema was given. */
  json: unknown;
  usage: Usage;
  provider: string;
  model: string;
  /** AI Gateway's log id (cf-aig-log-id), '' for the mock. */
  gatewayLog: string;
}

/** A failure the engine shouldn't try again (a bad request, a refusal, no setup): retries would only cost more. */
export class EngineError extends Error {
  fatal: boolean;
  constructor(message: string, fatal: boolean) {
    super(message);
    this.fatal = fatal;
  }
}

/**
 * True when the gateway is set up: account and gateway id, and either the Anthropic key (ANTHROPIC_API_KEY) or the
 * gateway's token (AIG_TOKEN) for a key stored in the gateway.
 */
export function gatewayReady(env: Env): boolean {
  return !!(env.AIG_ACCOUNT_ID && env.AIG_GATEWAY_ID && (env.ANTHROPIC_API_KEY || env.AIG_TOKEN));
}

/** The gateway's base URL for a provider, e.g. https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/anthropic */
export function gatewayUrl(env: Env, provider: string): string {
  const acct = encodeURIComponent(String(env.AIG_ACCOUNT_ID || ''));
  const gw = encodeURIComponent(String(env.AIG_GATEWAY_ID || ''));
  return `https://gateway.ai.cloudflare.com/v1/${acct}/${gw}/${provider}`;
}

/**
 * The provider a run really uses: the model row's, except that the mock stands in when ENGINE_MOCK is on, or on the
 * test stage while the gateway isn't set up yet. Live never falls back to the mock: it fails instead (nogateway).
 */
export function effectiveProvider(env: Env, stage: 'live' | 'test', m: ModelRow): string {
  if (m.provider === 'mock' || env.ENGINE_MOCK === 'on') return 'mock';
  if (!gatewayReady(env)) {
    if (stage === 'test') return 'mock';
    throw new EngineError('nogateway', true);
  }
  return m.provider;
}

/** One model call. fetchFn is for tests (a fake gateway); the Worker uses the global fetch. */
export async function callModel(env: Env, provider: string, m: ModelRow, req: ModelRequest, fetchFn?: typeof fetch): Promise<ModelAnswer> {
  if (provider === 'mock') {
    const json = req.mock();
    const text = JSON.stringify(json);
    // rough token counts, so the cost log and A/B sums have something to add up (cost is 0 for the mock row anyway)
    const inChars = req.system.length + JSON.stringify(req.messages).length;
    return { text, json, provider: 'mock', model: m.model, gatewayLog: '', usage: { input_tokens: Math.ceil(inChars / 4), output_tokens: Math.ceil(text.length / 4), cache_write: 0, cache_read: 0 } };
  }
  if (provider === 'anthropic') return callAnthropic(env, m, req, fetchFn);
  throw new EngineError('noprovider ' + provider, true);
}

async function callAnthropic(env: Env, m: ModelRow, req: ModelRequest, fetchFn?: typeof fetch): Promise<ModelAnswer> {
  // AI Gateway takes the Anthropic key only in x-api-key (not "Authorization: Bearer", which this SDK sends for apiKey),
  // so the key goes in as a header and the SDK's own auth is turned off. With no key here, the gateway uses the key
  // stored in it (a provider key, which needs an Authenticated gateway and AIG_TOKEN).
  const headers: Record<string, string | null> = { authorization: null };
  if (env.ANTHROPIC_API_KEY) headers['x-api-key'] = env.ANTHROPIC_API_KEY;
  if (env.AIG_TOKEN) headers['cf-aig-authorization'] = 'Bearer ' + env.AIG_TOKEN;
  const client = new Anthropic({
    apiKey: null,
    authToken: null,
    baseURL: gatewayUrl(env, 'anthropic'),
    defaultHeaders: headers,
    // the SDK retries rate limits and dropped connections itself; the engine's steps retry the rest
    maxRetries: 2,
    timeout: 120_000,
    ...(fetchFn ? { fetch: fetchFn } : {})
  });
  const outputConfig: Anthropic.OutputConfig = {};
  if (m.effort) outputConfig.effort = m.effort as NonNullable<Anthropic.OutputConfig['effort']>;
  if (req.schema) outputConfig.format = { type: 'json_schema', schema: req.schema };
  let res: Anthropic.Message, response: Response;
  try {
    ({ data: res, response } = await client.messages.create({
      model: m.model,
      max_tokens: m.max_tokens,
      // the system prompt is the same for every run of a job, so it is cached (cheaper input on later runs)
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: req.messages,
      ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {})
    }).withResponse());
  } catch (err) {
    // a request the API won't take (bad request, auth, not found) fails the same way every time
    if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.AuthenticationError ||
        err instanceof Anthropic.PermissionDeniedError || err instanceof Anthropic.NotFoundError) {
      throw new EngineError('anthropic ' + err.status + ': ' + err.message.slice(0, 200), true);
    }
    if (err instanceof Anthropic.APIError) throw new EngineError('anthropic ' + (err.status ?? '') + ': ' + err.message.slice(0, 200), false);
    throw new EngineError('anthropic: ' + (err instanceof Error ? err.message : String(err)).slice(0, 200), false);
  }
  const usage: Usage = {
    input_tokens: res.usage.input_tokens || 0,
    output_tokens: res.usage.output_tokens || 0,
    cache_write: res.usage.cache_creation_input_tokens || 0,
    cache_read: res.usage.cache_read_input_tokens || 0
  };
  const gatewayLog = response.headers.get('cf-aig-log-id') || '';
  const base = { usage, provider: 'anthropic', model: res.model || m.model, gatewayLog };
  if (res.stop_reason === 'refusal') throw new EngineFailure('refusal', false, base);
  if (res.stop_reason === 'max_tokens') throw new EngineFailure('cutoff', true, base);
  let text = '';
  for (const block of res.content) if (block.type === 'text') text += block.text;
  let json: unknown = null;
  if (req.schema) {
    try { json = JSON.parse(text); } catch { throw new EngineFailure('badjson', false, base); }
  }
  return { text, json, ...base };
}

/** A call that was made (and billed) but whose answer can't be used: the cost log still gets its tokens. */
export class EngineFailure extends EngineError {
  answer: Omit<ModelAnswer, 'text' | 'json'>;
  constructor(message: string, fatal: boolean, answer: Omit<ModelAnswer, 'text' | 'json'>) {
    super(message, fatal);
    this.answer = answer;
  }
}
