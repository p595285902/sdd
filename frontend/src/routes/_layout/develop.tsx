import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Send, Trash2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import ReactMarkdown from "react-markdown"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import useAuth from "@/hooks/useAuth"
import {
  type Chat,
  type ChatPage,
  type Conversation,
  chatRequest,
} from "@/lib/chat-api"
import { streamChat } from "@/lib/chat-stream"

export const Route = createFileRoute("/_layout/develop")({
  component: Develop,
  head: () => ({ meta: [{ title: "Develop" }] }),
})

function Develop() {
  const { user } = useAuth()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const loadingNext = useRef(false)
  const queryClient = useQueryClient()
  const activeStream = useRef<{
    controller: AbortController
    chatId: string | null
    responseId: string | null
  } | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [sendError, setSendError] = useState("")
  useEffect(() => {
    if (!user?.id) return
    const cancel = () => {
      activeStream.current?.controller.abort()
      activeStream.current = null
    }
    window.addEventListener("auth-state-change", cancel)
    return () => {
      window.removeEventListener("auth-state-change", cancel)
      cancel()
    }
  }, [user?.id])

  const selectChat = (id: string | null) => {
    activeStream.current?.controller.abort()
    activeStream.current = null
    setStreaming(false)
    setSelectedId(id)
    setDraft("")
    setSendError("")
    setTitleError("")
  }
  const resetHistory = () =>
    queryClient.resetQueries({ queryKey: ["chats", user?.id], exact: true })
  const submit = async () => {
    if (
      activeStream.current ||
      !draft.trim() ||
      !user ||
      (selectedId && !conversation.data)
    )
      return
    const text = draft
    const active = {
      controller: new AbortController(),
      chatId: selectedId,
      responseId: null as string | null,
    }
    activeStream.current = active
    setStreaming(true)
    setSendError("")
    try {
      await streamChat(text, selectedId, active.controller.signal, (event) => {
        if (activeStream.current !== active || active.controller.signal.aborted)
          return
        if (event.event === "start") {
          active.chatId = event.data.chat.id
          active.responseId = event.data.response.id
          setSelectedId(active.chatId)
          setDraft("")
          queryClient.setQueryData<Conversation>(
            ["chat", user.id, active.chatId],
            (old) => ({
              chat: event.data.chat,
              messages: [
                ...(old?.messages ?? []),
                event.data.user_message,
                event.data.response,
              ],
            }),
          )
          void resetHistory()
        } else if (
          event.data.chat_id === active.chatId &&
          event.data.response_id === active.responseId
        ) {
          queryClient.setQueryData<Conversation>(
            ["chat", user.id, active.chatId],
            (old) =>
              old && {
                ...old,
                messages: old.messages.map((message) =>
                  message.id === active.responseId
                    ? {
                        ...message,
                        content:
                          event.event === "delta"
                            ? message.content + event.data.delta
                            : message.content,
                        state:
                          event.event === "complete" ? "complete" : "streaming",
                      }
                    : message,
                ),
              },
          )
        }
      })
    } catch {
      if (activeStream.current !== active || active.controller.signal.aborted)
        return
      setSendError(
        active.responseId
          ? "Response interrupted. Your saved message is retained."
          : "Could not send the message. Please retry.",
      )
      if (!active.responseId) setDraft(text)
      else
        queryClient.setQueryData<Conversation>(
          ["chat", user.id, active.chatId],
          (old) =>
            old && {
              ...old,
              messages: old.messages.map((message) =>
                message.id === active.responseId
                  ? { ...message, state: "interrupted" }
                  : message,
              ),
            },
        )
    } finally {
      if (activeStream.current === active) {
        activeStream.current = null
        setStreaming(false)
      }
    }
  }
  const history = useInfiniteQuery({
    queryKey: ["chats", user?.id],
    enabled: !!user,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      chatRequest<ChatPage>(
        pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : "",
        { signal },
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const conversation = useQuery({
    queryKey: ["chat", user?.id, selectedId],
    enabled: !!user && !!selectedId && !streaming,
    queryFn: ({ signal }) =>
      chatRequest<Conversation>(`/${selectedId}`, { signal }),
    retry: false,
    refetchOnWindowFocus: false,
  })
  const chats = Array.from(
    new Map(
      history.data?.pages
        .flatMap((page) => page.data)
        .map((chat) => [chat.id, chat]),
    ).values(),
  )
  const currentChat = conversation.data?.chat
  const [renameOpen, setRenameOpen] = useState(false)
  const [titleDraft, setTitleDraft] = useState("")
  const [titleError, setTitleError] = useState("")
  const rename = useMutation({
    mutationFn: (title: string) =>
      chatRequest<Chat>(`/${selectedId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      }),
    onSuccess: (chat) => {
      queryClient.setQueryData<Conversation>(
        ["chat", user?.id, chat.id],
        (old) => old && { ...old, chat },
      )
      queryClient.setQueryData<InfiniteData<ChatPage>>(
        ["chats", user?.id],
        (old) =>
          old && {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              data: page.data.map((row) => (row.id === chat.id ? chat : row)),
            })),
          },
      )
      setRenameOpen(false)
    },
    onError: () => {
      setTitleError("Could not save the title. Please retry.")
      setRenameOpen(false)
    },
  })
  const [deleteTarget, setDeleteTarget] = useState<Chat | null>(null)
  const [deleteError, setDeleteError] = useState("")
  const deletion = useMutation({
    mutationFn: (chat: Chat) =>
      chatRequest(`/${chat.id}`, { method: "DELETE" }),
    onSuccess: (_data, chat) => {
      if (chat.id === selectedId) selectChat(null)
      queryClient.removeQueries({
        queryKey: ["chat", user?.id, chat.id],
        exact: true,
      })
      setDeleteTarget(null)
      void resetHistory()
    },
    onError: () => setDeleteError("Could not delete the chat. Please retry."),
  })
  const loadNext = async () => {
    if (!history.hasNextPage || history.isFetching || loadingNext.current)
      return
    loadingNext.current = true
    try {
      await history.fetchNextPage()
    } finally {
      loadingNext.current = false
    }
  }

  return (
    <div
      className="grid h-full min-h-0 grid-cols-[16rem_minmax(0,1fr)_14rem]"
      data-testid="develop-workspace"
    >
      <section
        aria-label="Chat history"
        className="flex min-h-0 flex-col border-r"
      >
        <div className="flex flex-col gap-3 border-b p-4">
          <h2 className="font-semibold">Chat history</h2>
          <Button onClick={() => selectChat(null)}>New Chat</Button>
        </div>
        <div
          data-testid="history-scroll"
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={(event) => {
            const target = event.currentTarget
            if (
              target.scrollHeight - target.scrollTop - target.clientHeight <
                40 &&
              !history.isError
            )
              void loadNext()
          }}
        >
          {history.isPending && (
            <p role="status" className="p-4">
              Loading chat history…
            </p>
          )}
          {history.isSuccess && chats.length === 0 && (
            <p className="p-4">No chats yet</p>
          )}
          {chats.map((chat) => (
            <div key={chat.id} className="flex min-h-20 border-b">
              <button
                type="button"
                data-testid="history-chat"
                data-chat-id={chat.id}
                aria-pressed={chat.id === selectedId}
                onClick={() => selectChat(chat.id)}
                className={`min-w-0 flex-1 break-words px-4 py-3 text-left hover:bg-muted ${chat.id === selectedId ? "bg-muted" : ""}`}
              >
                {chat.title}
              </button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Delete ${chat.title}`}
                className="my-auto mr-2 shrink-0"
                onClick={() => {
                  setDeleteError("")
                  setDeleteTarget(chat)
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {history.isFetchingNextPage && (
            <p role="status" className="p-4">
              Loading more chats…
            </p>
          )}
          {history.isError && (
            <div role="alert" className="p-4">
              <p>Could not load chat history.</p>
              <Button
                variant="outline"
                onClick={() =>
                  history.isFetchNextPageError
                    ? void loadNext()
                    : void history.refetch()
                }
              >
                Retry history
              </Button>
            </div>
          )}
        </div>
      </section>
      <section
        aria-label="Conversation"
        className="flex min-h-0 min-w-0 flex-col border-r"
      >
        <header className="flex items-center justify-between gap-2 border-b p-4">
          <h1 className="truncate text-xl font-semibold">
            {selectedId ? (currentChat?.title ?? "Chat") : "New chat"}
          </h1>
          {currentChat && (
            <Button
              variant="outline"
              disabled={streaming}
              onClick={() => {
                setTitleDraft(currentChat.title)
                setTitleError("")
                setRenameOpen(true)
              }}
            >
              Rename chat
            </Button>
          )}
          {currentChat && (
            <Button
              variant="destructive"
              disabled={streaming}
              onClick={() => {
                setDeleteError("")
                setDeleteTarget(currentChat)
              }}
            >
              Delete chat
            </Button>
          )}
        </header>
        {titleError && !renameOpen && (
          <p role="alert" className="px-4 text-destructive">
            {titleError}
          </p>
        )}
        <div
          data-testid="conversation-messages"
          className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
        >
          {selectedId && conversation.isPending && (
            <p role="status">Loading conversation…</p>
          )}
          {selectedId && conversation.isError && (
            <div role="alert">
              <p>Could not load this conversation.</p>
              <Button
                variant="outline"
                onClick={() => void conversation.refetch()}
              >
                Retry conversation
              </Button>
            </div>
          )}
          {selectedId &&
            !conversation.isError &&
            conversation.data?.messages.map((message) => (
              <div
                key={message.id}
                data-testid="chat-message"
                data-message-id={message.id}
                data-role={message.role}
                data-state={message.state}
                className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] whitespace-pre-wrap rounded-lg p-3 ${message.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted"}`}
                >
                  {message.role === "user" ? (
                    message.content
                  ) : (
                    <ReactMarkdown
                      skipHtml
                      components={{
                        h1: ({ children }) => (
                          <h1 className="mb-3 text-2xl font-bold">
                            {children}
                          </h1>
                        ),
                        h2: ({ children }) => (
                          <h2 className="my-3 text-xl font-semibold">
                            {children}
                          </h2>
                        ),
                        p: ({ children }) => <p className="my-3">{children}</p>,
                      }}
                    >
                      {message.content}
                    </ReactMarkdown>
                  )}
                  {message.state === "interrupted" && (
                    <p role="status">Response interrupted</p>
                  )}
                </div>
              </div>
            ))}
        </div>
        {sendError && (
          <p role="alert" className="px-4 text-destructive">
            {sendError}
          </p>
        )}
        <div className="flex items-end gap-2 border-t p-4">
          <textarea
            aria-label="Message"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={streaming}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault()
                void submit()
              }
            }}
            className="min-h-20 min-w-0 flex-1 resize-none rounded-md border bg-background p-3"
          />
          <Button
            aria-label="Send message"
            disabled={streaming || !draft.trim()}
            onClick={() => void submit()}
          >
            <Send className="size-4" />
          </Button>
        </div>
      </section>
      <aside aria-label="Context" />
      <Dialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open && !deletion.isPending) setDeleteTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete chat</DialogTitle>
            <DialogDescription>
              Delete {deleteTarget?.title}? This permanently removes its
              conversation.
            </DialogDescription>
          </DialogHeader>
          {deleteError && (
            <p role="alert" className="text-destructive">
              {deleteError}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deletion.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deletion.isPending}
              onClick={() => {
                if (deleteTarget) deletion.mutate(deleteTarget)
              }}
            >
              Confirm deletion
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (!titleDraft.trim()) {
                setTitleError("Title must not be blank.")
                return
              }
              rename.mutate(titleDraft.trim())
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename chat</DialogTitle>
              <DialogDescription>
                Change this chat's title without changing its history order.
              </DialogDescription>
            </DialogHeader>
            <Input
              aria-label="Title"
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              className="my-4"
            />
            {titleError && (
              <p role="alert" className="mb-4 text-destructive">
                {titleError}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={rename.isPending}
                onClick={() => setRenameOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={rename.isPending}>
                Save title
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
