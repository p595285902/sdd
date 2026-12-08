import type { ChatMessagePublic, ChatPublic, ChatSend } from "@/client"

export type ChatStreamEvent =
  | {
      event: "start"
      data: {
        chat: ChatPublic
        user_message: ChatMessagePublic
        response: ChatMessagePublic
      }
    }
  | { event: "delta"; data: { response_id: string; text: string } }
  | { event: "done"; data: { response: ChatMessagePublic } }

// One explicit fetch, never a reconnect/retry of this non-idempotent POST.
export async function streamUserMessage(
  body: ChatSend,
  signal: AbortSignal,
  onEvent: (event: ChatStreamEvent) => void,
) {
  const response = await fetch(
    `${import.meta.env.VITE_API_URL ?? ""}/api/v1/chats/messages/stream`,
    {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${localStorage.getItem("access_token") ?? ""}`,
      },
      body: JSON.stringify(body),
    },
  )
  if ([401, 403].includes(response.status)) {
    localStorage.removeItem("access_token")
    window.location.assign("/login")
    throw new Error("Please sign in")
  }
  if (!response.ok || !response.body)
    throw new Error("Could not save the user message. Please retry manually.")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let complete = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let end = buffer.indexOf("\n\n")
      while (end !== -1) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const name = block
          .split("\n")
          .find((line) => line.startsWith("event: "))
          ?.slice(7)
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n")
        if (name === "start" || name === "delta" || name === "done") {
          onEvent({ event: name, data: JSON.parse(data) } as ChatStreamEvent)
          if (name === "done") complete = true
        }
        end = buffer.indexOf("\n\n")
      }
    }
    if (!complete)
      throw new Error("Response interrupted. Saved progress is incomplete.")
  } finally {
    reader.releaseLock()
  }
}
