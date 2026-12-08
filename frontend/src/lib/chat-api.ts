export interface Chat {
  id: string
  owner_id: string
  title: string
  created_at: string
  latest_user_message_at: string
}

export interface ChatMessage {
  id: string
  chat_id: string
  sequence: number
  role: "user" | "response"
  content: string
  state: "streaming" | "complete" | "interrupted"
}

export interface ChatPage {
  data: Chat[]
  next_cursor: string | null
}

export interface Conversation {
  chat: Chat
  messages: ChatMessage[]
}

export async function chatRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(
    `${import.meta.env.VITE_API_URL ?? ""}/api/v1/chats${path}`,
    {
      ...options,
      headers: {
        Authorization: `Bearer ${localStorage.getItem("access_token") ?? ""}`,
        ...options.headers,
      },
    },
  )
  if ([401, 403].includes(response.status)) {
    localStorage.removeItem("access_token")
    window.location.assign("/login")
    throw new Error("Please sign in")
  }
  if (!response.ok) throw new Error("The request failed. Please retry.")
  return response.json()
}
