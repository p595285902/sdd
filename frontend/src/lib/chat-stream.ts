import { createSseClient } from "@/client/core/serverSentEvents.gen"
import type { Chat, ChatMessage } from "@/lib/chat-api"

export type ChatStreamEvent =
  | {
      event: "start"
      data: { chat: Chat; user_message: ChatMessage; response: ChatMessage }
    }
  | {
      event: "delta"
      data: { chat_id: string; response_id: string; delta: string }
    }
  | { event: "complete"; data: { chat_id: string; response_id: string } }

// A POST must never be reconnected/replayed: one attempt, manual retries only.
export async function streamChat(
  text: string,
  chatId: string | null,
  signal: AbortSignal,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  let failure: unknown
  let complete = false
  const { stream } = createSseClient({
    url: `${import.meta.env.VITE_API_URL ?? window.location.origin}/api/v1/chats/stream`,
    method: "POST",
    signal,
    headers: {
      Authorization: `Bearer ${localStorage.getItem("access_token") ?? ""}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    serializedBody: JSON.stringify({ text, chat_id: chatId }),
    sseMaxRetryAttempts: 1,
    fetch: async (request, options) => {
      const response = await fetch(request, options)
      if ([401, 403].includes(response.status)) {
        localStorage.removeItem("access_token")
        window.location.assign("/login")
      }
      return response
    },
    onSseError: (error) => {
      failure = error
    },
    onSseEvent: ({ event, data }) => {
      if (event === "error") throw new Error("Response interrupted")
      if (event !== "start" && event !== "delta" && event !== "complete") return
      if (event === "complete") complete = true
      onEvent({ event, data } as ChatStreamEvent)
    },
  })
  for await (const _event of stream) {
    /* Rendering is handled by onSseEvent. */
  }
  if (signal.aborted) return
  if (failure) throw failure
  if (!complete) throw new Error("Response interrupted before completion")
}
