async function requestStardewJson(url, {
  method = "GET",
  body = null,
  timeoutMs = 3_000,
  errorPrefix = "NagiBridge HTTP",
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new Error("Stardew bridge client requires fetch");
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(100, positiveInteger(timeoutMs, 3_000)),
  );
  timer.unref?.();
  try {
    const response = await fetchImpl(url, {
      method,
      headers: body === null || body === undefined
        ? undefined
        : { "Content-Type": "application/json" },
      body: body === null || body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await response.text();
    let parsed = {};
    try {
      parsed = raw ? JSON.parse(raw) : {};
    } catch {
      parsed = { error: raw };
    }
    if (!response.ok) {
      throw new Error(parsed?.error || `${errorPrefix} ${response.status}`);
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

module.exports = { requestStardewJson };

