export async function chatRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(
    `${import.meta.env.VITE_API_URL ?? ""}/api/v1/chats${path}`,
    {
      ...options,
      headers: {
        "Content-Type": "application/json",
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
