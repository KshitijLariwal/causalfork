#!/usr/bin/env node
/**
 * CausalFork — Zero-dependency provider & model-slug availability probe.
 * Reads .dev.vars from the repo root (gracefully skips missing or REPLACE_WITH_... keys).
 * Sends tiny 1-turn JSON-mode probes (max_tokens / maxOutputTokens <= 32, 12s timeout).
 * Never prints any API key, token, or Authorization header.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TIMEOUT_MS = 12_000;
const GEMMA_31B_TIMEOUT_MS = 20_000;
const OPENROUTER_SPACING_MS = 1_500;
const MAX_OUTPUT_TOKENS = 32;
const END_OF_TRACE_SENTINEL = '\n---END_OF_TRACE---';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function loadDevVars(rootDir) {
  const vars = {};
  const devVarsPath = path.join(rootDir, '.dev.vars');
  if (!fs.existsSync(devVarsPath)) {
    return vars;
  }
  const content = fs.readFileSync(devVarsPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

function getValidSecret(devVars, key) {
  const value = (devVars[key] ?? process.env[key] ?? '').trim();
  if (!value || value.startsWith('REPLACE_WITH_')) {
    return null;
  }
  return value;
}

function sanitizeNote(input, secretsToRedact) {
  let text = String(input ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
  for (const secret of secretsToRedact) {
    if (secret && secret.length >= 6) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  if (text.length > 140) {
    text = `${text.slice(0, 137)}...`;
  }
  return text || '—';
}

function extractRateLimitNotes(headers) {
  const headerNames = [
    'x-ratelimit-remaining-requests',
    'x-ratelimit-limit-requests',
    'x-ratelimit-remaining-tokens',
    'x-ratelimit-remaining',
    'retry-after',
  ];
  const parts = [];
  for (const name of headerNames) {
    const val = headers.get(name);
    if (val !== null && val !== '') {
      parts.push(`${name}=${val}`);
    }
  }
  return parts.join(', ');
}

function stripJsonFences(text) {
  return String(text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function isJsonObjectString(text) {
  const cleaned = stripJsonFences(text);
  if (!cleaned) return false;
  try {
    const parsed = JSON.parse(cleaned);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url, options, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    const latencyMs = Math.round(performance.now() - startedAt);
    return { response, text, latencyMs, error: null };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - startedAt);
    const message = err?.name === 'AbortError' ? `Timeout after ${timeoutMs}ms` : String(err?.message ?? err);
    return { response: null, text: '', latencyMs, error: message };
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractErrorSnippet(rawBody) {
  try {
    const parsed = JSON.parse(rawBody);
    const msg =
      parsed?.error?.message ??
      parsed?.errors?.[0]?.message ??
      parsed?.message ??
      rawBody;
    return String(msg);
  } catch {
    return rawBody;
  }
}

async function probeGoogleDecision(apiKey, model, secrets) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/decisions';
  const body = {
    model,
    input: `Step 0 - Agent: Tool call succeeded with valid JSON.${END_OF_TRACE_SENTINEL}`,
    questions: {
      has_error: {
        type: 'noul',
        instructions: 'Did an error occur in this step?',
      },
    },
  };

  const { response, text, latencyMs, error } = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (error) {
    return { provider: 'Google AI Studio', model, status: 'ERR', latencyMs, jsonOk: 'No', notes: sanitizeNote(error, secrets) };
  }

  const rlNotes = extractRateLimitNotes(response.headers);
  if (!response.ok) {
    const notes = [rlNotes, extractErrorSnippet(text)].filter(Boolean).join('; ');
    return {
      provider: 'Google AI Studio',
      model,
      status: String(response.status),
      latencyMs,
      jsonOk: 'No',
      notes: sanitizeNote(notes, secrets),
    };
  }

  let noulVal = null;
  try {
    const data = JSON.parse(text);
    const raw = data?.answers?.has_error?.noul;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1) {
      noulVal = raw;
    }
  } catch {
    noulVal = null;
  }

  const valid = noulVal !== null;
  const noteParts = [rlNotes, valid ? `noul=${noulVal} (decisions endpoint)` : 'Missing valid answers.has_error.noul in [0,1]'].filter(Boolean);
  return {
    provider: 'Google AI Studio',
    model,
    status: String(response.status),
    latencyMs,
    jsonOk: valid ? 'Yes (0 out-tok)' : 'No',
    notes: sanitizeNote(noteParts.join('; '), secrets),
  };
}

async function probeGoogleAIStudio(apiKey, model, secrets) {
  if (model === 'gemini-decision-2') {
    return probeGoogleDecision(apiKey, model, secrets);
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const timeoutMs = model === 'gemma-4-31b-it' ? GEMMA_31B_TIMEOUT_MS : TIMEOUT_MS;
  const body = {
    contents: [{ parts: [{ text: 'Return ONLY JSON: {"ok":true}' }] }],
    generationConfig: {
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      responseMimeType: 'application/json',
    },
  };

  const { response, text, latencyMs, error } = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );

  if (error) {
    return { provider: 'Google AI Studio', model, status: 'ERR', latencyMs, jsonOk: 'No', notes: sanitizeNote(error, secrets) };
  }

  const rlNotes = extractRateLimitNotes(response.headers);
  if (!response.ok) {
    const snippet = extractErrorSnippet(text);
    const notes = [rlNotes, snippet].filter(Boolean).join('; ');
    return {
      provider: 'Google AI Studio',
      model,
      status: String(response.status),
      latencyMs,
      jsonOk: 'No',
      notes: sanitizeNote(notes, secrets),
    };
  }

  let outputText = '';
  try {
    const data = JSON.parse(text);
    outputText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  } catch {
    outputText = '';
  }

  return {
    provider: 'Google AI Studio',
    model,
    status: String(response.status),
    latencyMs,
    jsonOk: isJsonObjectString(outputText) ? 'Yes' : 'No',
    notes: sanitizeNote(rlNotes || 'OK', secrets),
  };
}

async function probeOpenRouter(apiKey, model, secrets) {
  const url = 'https://openrouter.ai/api/v1/chat/completions';
  const body = {
    model,
    messages: [{ role: 'user', content: 'Return ONLY JSON: {"ok":true}' }],
    max_tokens: MAX_OUTPUT_TOKENS,
    response_format: { type: 'json_object' },
  };

  const { response, text, latencyMs, error } = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (error) {
    return { provider: 'OpenRouter', model, status: 'ERR', latencyMs, jsonOk: 'No', notes: sanitizeNote(error, secrets) };
  }

  const rlNotes = extractRateLimitNotes(response.headers);
  if (!response.ok) {
    const notes = [rlNotes, extractErrorSnippet(text)].filter(Boolean).join('; ');
    return {
      provider: 'OpenRouter',
      model,
      status: String(response.status),
      latencyMs,
      jsonOk: 'No',
      notes: sanitizeNote(notes, secrets),
    };
  }

  let outputText = '';
  try {
    const data = JSON.parse(text);
    outputText = data?.choices?.[0]?.message?.content ?? '';
  } catch {
    outputText = '';
  }

  return {
    provider: 'OpenRouter',
    model,
    status: String(response.status),
    latencyMs,
    jsonOk: isJsonObjectString(outputText) ? 'Yes' : 'No',
    notes: sanitizeNote(rlNotes || 'OK', secrets),
  };
}

async function probeGroq(apiKey, model, secrets) {
  const url = 'https://api.groq.com/openai/v1/chat/completions';
  const isGuardClassifier = model.includes('prompt-guard');
  const isGptOss120b = model === 'openai/gpt-oss-120b';
  const body = isGuardClassifier
    ? {
        model,
        messages: [{ role: 'user', content: 'Hello, status check.' }],
        max_tokens: 16,
      }
    : isGptOss120b
      ? {
          model,
          messages: [{ role: 'user', content: 'Return ONLY valid JSON: {"ok":true}' }],
          max_completion_tokens: 256,
          response_format: { type: 'json_object' },
        }
      : {
          model,
          messages: [{ role: 'user', content: 'Return ONLY JSON: {"ok":true}' }],
          max_tokens: MAX_OUTPUT_TOKENS,
          response_format: { type: 'json_object' },
        };

  const { response, text, latencyMs, error } = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (error) {
    return { provider: 'Groq', model, status: 'ERR', latencyMs, jsonOk: isGuardClassifier ? 'N/A' : 'No', notes: sanitizeNote(error, secrets) };
  }

  const rlNotes = extractRateLimitNotes(response.headers);
  if (!response.ok) {
    const notes = [rlNotes, extractErrorSnippet(text)].filter(Boolean).join('; ');
    return {
      provider: 'Groq',
      model,
      status: String(response.status),
      latencyMs,
      jsonOk: isGuardClassifier ? 'N/A' : 'No',
      notes: sanitizeNote(notes, secrets),
    };
  }

  let outputText = '';
  try {
    const data = JSON.parse(text);
    outputText = data?.choices?.[0]?.message?.content ?? '';
  } catch {
    outputText = '';
  }

  const jsonOk = isGuardClassifier ? 'N/A (guard)' : isJsonObjectString(outputText) ? 'Yes' : 'No';
  return {
    provider: 'Groq',
    model,
    status: String(response.status),
    latencyMs,
    jsonOk,
    notes: sanitizeNote(rlNotes || (isGuardClassifier ? 'Classifier score response' : 'OK'), secrets),
  };
}

async function probeCloudflareWorkersAI(accountId, apiToken, model, secrets) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
  const isEmbedding = model.includes('bge-');
  const body = isEmbedding
    ? { text: ['causalfork probe'] }
    : {
        messages: [{ role: 'user', content: 'Return ONLY JSON: {"ok":true}' }],
        max_tokens: MAX_OUTPUT_TOKENS,
        response_format: { type: 'json_object' },
      };

  const { response, text, latencyMs, error } = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiToken}`,
    },
    body: JSON.stringify(body),
  });

  if (error) {
    return { provider: 'Workers AI', model, status: 'ERR', latencyMs, jsonOk: isEmbedding ? 'N/A' : 'No', notes: sanitizeNote(error, secrets) };
  }

  const rlNotes = extractRateLimitNotes(response.headers);
  if (!response.ok) {
    const notes = [rlNotes, extractErrorSnippet(text)].filter(Boolean).join('; ');
    return {
      provider: 'Workers AI',
      model,
      status: String(response.status),
      latencyMs,
      jsonOk: isEmbedding ? 'N/A' : 'No',
      notes: sanitizeNote(notes, secrets),
    };
  }

  if (isEmbedding) {
    let hasVector = false;
    try {
      const data = JSON.parse(text);
      const vec = data?.result?.data?.[0];
      hasVector = Array.isArray(vec) && vec.length > 0;
    } catch {
      hasVector = false;
    }
    return {
      provider: 'Workers AI',
      model,
      status: String(response.status),
      latencyMs,
      jsonOk: 'N/A (embed)',
      notes: sanitizeNote(rlNotes || (hasVector ? 'Embedding vector returned' : 'Unexpected embed payload'), secrets),
    };
  }

  let outputText = '';
  try {
    const data = JSON.parse(text);
    const result = data?.result;
    if (typeof result?.response === 'string') {
      outputText = result.response;
    } else if (typeof result?.choices?.[0]?.message?.content === 'string') {
      outputText = result.choices[0].message.content;
    } else if (result?.response && typeof result.response === 'object') {
      outputText = JSON.stringify(result.response);
    }
  } catch {
    outputText = '';
  }

  return {
    provider: 'Workers AI',
    model,
    status: String(response.status),
    latencyMs,
    jsonOk: isJsonObjectString(outputText) ? 'Yes' : 'No',
    notes: sanitizeNote(rlNotes || 'OK', secrets),
  };
}

function printMarkdownTable(rows) {
  console.log('| Provider | Model Slug | HTTP Status | Latency (ms) | JSON Mode OK | Rate-Limit Headers / Notes |');
  console.log('| :--- | :--- | :--- | :--- | :--- | :--- |');
  for (const row of rows) {
    console.log(
      `| ${row.provider} | \`${row.model}\` | ${row.status} | ${row.latencyMs} | ${row.jsonOk} | ${row.notes} |`,
    );
  }
}

async function main() {
  const devVars = loadDevVars(REPO_ROOT);

  const geminiKey = getValidSecret(devVars, 'GEMINI_API_KEY');
  const openRouterKey = getValidSecret(devVars, 'OPENROUTER_API_KEY');
  const groqKey = getValidSecret(devVars, 'GROQ_API_KEY');
  const cfAccountId = getValidSecret(devVars, 'CLOUDFLARE_ACCOUNT_ID');
  const cfApiToken = getValidSecret(devVars, 'CLOUDFLARE_API_TOKEN');

  const secretsToRedact = [geminiKey, openRouterKey, groqKey, cfAccountId, cfApiToken].filter(Boolean);
  const rows = [];

  if (geminiKey) {
    const googleModels = [
      'gemma-4-26b-a4b-it',
      'gemma-4-31b-it',
      'gemini-3.5-flash-lite',
      'gemini-helium',
      'gemini-decision-2',
    ];
    for (const model of googleModels) {
      rows.push(await probeGoogleAIStudio(geminiKey, model, secretsToRedact));
    }
  } else {
    rows.push({ provider: 'Google AI Studio', model: '*', status: 'SKIPPED', latencyMs: '—', jsonOk: '—', notes: 'GEMINI_API_KEY missing or placeholder' });
  }

  if (openRouterKey) {
    const openRouterModels = [
      'z-ai/glm-5.3:free',
      'prime-intellect/intellect-4:free',
      'google/gemma-4-26b-a4b-it:free',
    ];
    for (let i = 0; i < openRouterModels.length; i += 1) {
      if (i > 0) await sleep(OPENROUTER_SPACING_MS);
      rows.push(await probeOpenRouter(openRouterKey, openRouterModels[i], secretsToRedact));
    }
  } else {
    rows.push({ provider: 'OpenRouter', model: '*', status: 'SKIPPED', latencyMs: '—', jsonOk: '—', notes: 'OPENROUTER_API_KEY missing or placeholder' });
  }

  if (groqKey) {
    const groqModels = [
      'openai/gpt-oss-120b',
      'meta-llama/llama-prompt-guard-2-86m',
    ];
    for (const model of groqModels) {
      rows.push(await probeGroq(groqKey, model, secretsToRedact));
    }
  } else {
    rows.push({ provider: 'Groq', model: '*', status: 'SKIPPED', latencyMs: '—', jsonOk: '—', notes: 'GROQ_API_KEY missing or placeholder' });
  }

  if (cfAccountId && cfApiToken) {
    const cfModels = [
      '@cf/google/gemma-4-26b-a4b-it',
      '@cf/zai-org/glm-4.7-flash',
      '@cf/cloudflare/clef-2',
      '@cf/baai/bge-small-en-v1.5',
    ];
    for (const model of cfModels) {
      rows.push(await probeCloudflareWorkersAI(cfAccountId, cfApiToken, model, secretsToRedact));
    }
  } else {
    rows.push({
      provider: 'Workers AI',
      model: '*',
      status: 'SKIPPED',
      latencyMs: '—',
      jsonOk: '—',
      notes: 'CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN missing or placeholder',
    });
  }

  printMarkdownTable(rows);
}

main().catch((err) => {
  console.error('Probe failed:', String(err?.message ?? err));
  process.exit(1);
});
