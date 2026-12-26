// One small client for every OpenAI-compatible provider. Free tiers have low daily limits,
// so a provider that returns an error is rested and the next one is tried.
export function createLlm(config, fetchImpl = fetch) {
  const restingUntil = new Map();

  return {
    enabled: config.llmProviders.length > 0,

    /** Returns the model's text, or null if no provider could answer. Never throws. */
    async complete(system, user, { timeoutMs = 4000, maxTokens = 800 } = {}) {
      const deadline = Date.now() + timeoutMs;
      for (const provider of config.llmProviders) {
        const id = `${provider.name}:${provider.model}`;
        const remaining = deadline - Date.now();
        if (remaining < 300) break;
        if ((restingUntil.get(id) || 0) > Date.now()) continue;
        try {
          const res = await fetchImpl(`${provider.url}/chat/completions`, {
            method: 'POST',
            headers: { authorization: `Bearer ${provider.key}`, 'content-type': 'application/json' },
            signal: AbortSignal.timeout(remaining),
            body: JSON.stringify({
              model: provider.model,
              max_tokens: maxTokens,
              temperature: 0.4,
              messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            }),
          });
          if (!res.ok) {
            const wait = res.status === 429 ? 60_000 : 300_000;
            restingUntil.set(id, Date.now() + wait);
            console.warn(`llm ${id} returned ${res.status}`);
            continue;
          }
          const text = (await res.json()).choices?.[0]?.message?.content?.trim();
          if (text) return text;
        } catch (err) {
          console.warn(`llm ${id} failed: ${err.message}`);
        }
      }
      return null;
    },
  };
}

/** Pulls the first JSON object or array out of a model reply. */
export function parseJson(text) {
  const match = text?.match(/[[{][\s\S]*[\]}]/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}
