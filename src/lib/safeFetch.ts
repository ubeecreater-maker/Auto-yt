/**
 * Safely parses JSON from a Fetch Response.
 * Prevents cryptic "Unexpected token 'A', \"A server e\"... is not valid JSON"
 * errors when a serverless host returns an HTML or plain-text error page.
 */
export async function parseJsonSafe<T = Record<string, unknown>>(
  res: Response
): Promise<{ ok: boolean; status: number; data: T | null; rawText: string }> {
  const rawText = await res.text();
  if (!rawText.trim()) {
    return { ok: res.ok, status: res.status, data: null, rawText: '' };
  }
  try {
    const data = JSON.parse(rawText) as T;
    return { ok: res.ok, status: res.status, data, rawText };
  } catch {
    return { ok: false, status: res.status, data: null, rawText };
  }
}

export function formatApiFailureMessage(
  status: number,
  rawText: string,
  fallback: string
): string {
  const clean = rawText.replace(/\s+/g, ' ').trim();
  if (clean.includes('FUNCTION_INVOCATION_FAILED') || clean.startsWith('A server error')) {
    return `Server API returned HTTP ${status} (serverless function crashed). Push the latest code to GitHub so Vercel redeploys the fixed API handler.`;
  }
  if (clean.startsWith('<!doctype') || clean.startsWith('<html')) {
    return `Server API returned HTTP ${status} HTML instead of JSON. Check Vercel deployment logs.`;
  }
  if (clean) {
    return `Server returned HTTP ${status}: ${clean.slice(0, 180)}`;
  }
  return fallback;
}
