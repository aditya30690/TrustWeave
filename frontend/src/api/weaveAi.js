const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || "http://localhost:8000"
).replace(/\/+$/, "");

const TIMEOUT_MS = 40000;

// One request to POST /api/weave-ai/chat (Gemini runs on the backend; no key ever reaches the browser).
// `signal` (optional) lets the caller cancel: a cancelled request resolves to { ok: false, aborted: true }.
export async function sendWeaveMessage(messages, page, signal) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined =
    signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : signal || timeout;

  try {
    const response = await fetch(`${API_BASE_URL}/api/weave-ai/chat`, {
      method: "POST",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ messages, page }),
      signal: combined,
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      let message =
        typeof data?.detail === "string" ? data.detail : "Weave AI is temporarily unavailable. Please try again.";
      if (response.status === 401) message = "Your session has ended. Please sign in again to use Weave AI.";
      if (response.status === 429 && typeof data?.detail !== "string") {
        message = "Too many messages in a short time. Please wait a moment and try again.";
      }
      return { ok: false, status: response.status, message };
    }

    if (typeof data?.reply !== "string") {
      return {
        ok: false,
        message: "Weave AI returned an unexpected response.",
      };
    }

    return { ok: true, reply: data.reply };
  } catch (error) {
    if (signal?.aborted) return { ok: false, aborted: true, message: "" };
    return {
      ok: false,
      message:
        error?.name === "TimeoutError" || timeout.aborted
          ? "Weave AI took too long to respond. Please try again."
          : "Cannot reach Weave AI. Please check your connection and try again.",
    };
  }
}
