import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Send } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import type {
  ChatDetail,
  ChatMessagePublic,
  ChatPublic,
  ChatsPublic,
} from "@/client"
import { chatRequest } from "@/components/Develop/api"
import { ConversationMessage } from "@/components/Develop/ConversationMessage"
import { DeleteChat } from "@/components/Develop/DeleteChat"
import { RenameChat } from "@/components/Develop/RenameChat"
import { streamUserMessage } from "@/components/Develop/stream"
import useAuth from "@/hooks/useAuth"

export const Route = createFileRoute("/_layout/develop")({
  component: Develop,
})

function Develop() {
  const [draft, setDraft] = useState("")
  const [currentChat, setCurrentChat] = useState<ChatPublic | null>(null)
  const { user } = useAuth()
  const fetchingNext = useRef(false)
  const queryClient = useQueryClient()
  const [streaming, setStreaming] = useState(false)
  const [sendError, setSendError] = useState("")
  const [mutationError, setMutationError] = useState("")
  const [liveMessages, setLiveMessages] = useState<ChatMessagePublic[] | null>(
    null,
  )
  const streamSequence = useRef(0)
  const composing = useRef(false)
  const streamController = useRef<AbortController | null>(null)
  const accountId = useRef(user?.id)
  useEffect(() => {
    if (accountId.current !== user?.id) {
      accountId.current = user?.id
      streamController.current = null
      setCurrentChat(null)
      setLiveMessages(null)
      setStreaming(false)
      setDraft("")
      setSendError("")
      setMutationError("")
    }
    return () => {
      streamSequence.current++
      streamController.current?.abort()
    }
  }, [user?.id])
  const history = useInfiniteQuery({
    queryKey: ["chats", user?.id],
    enabled: Boolean(user?.id),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      chatRequest<ChatsPublic>(
        pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : "",
        { signal },
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
  })
  const conversation = useQuery({
    queryKey: ["conversation", user?.id, currentChat?.id],
    enabled: Boolean(user?.id && currentChat?.id && !streaming),
    queryFn: ({ signal }) =>
      chatRequest<ChatDetail>(`/${currentChat?.id}`, { signal }),
    retry: false,
  })
  function leaveConversation() {
    streamSequence.current++
    streamController.current?.abort()
    streamController.current = null
    setStreaming(false)
    setLiveMessages(null)
    setSendError("")
    setMutationError("")
    setDraft("")
  }

  function deletedChat(id: string) {
    if (id === currentChat?.id) {
      leaveConversation()
      setCurrentChat(null)
    }
    setMutationError("")
    queryClient.removeQueries({ queryKey: ["conversation", user?.id, id] })
    void queryClient.resetQueries({ queryKey: ["chats", user?.id] })
  }

  async function submit() {
    const content = draft.trim()
    if (
      !content ||
      streamController.current ||
      !user?.id ||
      (currentChat && conversation.isPending)
    )
      return
    const sequence = ++streamSequence.current
    const controller = new AbortController()
    streamController.current = controller
    setStreaming(true)
    setSendError("")
    let savedChat: ChatPublic | null = null
    let messages = [...(liveMessages ?? conversation.data?.messages ?? [])]
    let accepted = false
    try {
      await streamUserMessage(
        { chat_id: currentChat?.id, content },
        controller.signal,
        (event) => {
          if (sequence !== streamSequence.current || controller.signal.aborted)
            return
          if (event.event === "start") {
            accepted = true
            savedChat = event.data.chat
            messages = [
              ...messages,
              event.data.user_message,
              event.data.response,
            ]
            setCurrentChat(savedChat)
            setDraft("")
            void queryClient.resetQueries({ queryKey: ["chats", user.id] })
          } else if (event.event === "delta") {
            messages = messages.map((message) =>
              message.id === event.data.response_id
                ? { ...message, content: message.content + event.data.text }
                : message,
            )
          } else {
            messages = messages.map((message) =>
              message.id === event.data.response.id
                ? event.data.response
                : message,
            )
          }
          setLiveMessages(messages)
          if (savedChat)
            queryClient.setQueryData(["conversation", user.id, savedChat.id], {
              ...savedChat,
              messages,
            })
        },
      )
    } catch {
      if (sequence !== streamSequence.current) return
      if (accepted) {
        messages = messages.map((message) =>
          message.state === "streaming"
            ? { ...message, state: "interrupted" as const }
            : message,
        )
        setLiveMessages(messages)
        setSendError("Response interrupted. Saved progress is incomplete.")
      } else {
        setSendError(
          "Could not save the user message. Your draft is retained; retry manually.",
        )
      }
    } finally {
      if (sequence === streamSequence.current) {
        streamController.current = null
        setStreaming(false)
      }
    }
  }

  const messages = liveMessages ?? conversation.data?.messages ?? []
  const chats = [
    ...new Map(
      history.data?.pages
        .flatMap((page) => page.data)
        .map((chat) => [chat.id, chat]),
    ).values(),
  ]
  return (
    <section
      aria-label="Develop workspace"
      className="grid h-[calc(100dvh-8rem)] min-h-0 grid-cols-[240px_minmax(0,1fr)_240px]"
    >
      <aside
        aria-label="Chat history"
        className="flex min-h-0 flex-col border-r"
      >
        <div className="border-b p-4">
          <h2 className="font-medium">Chat history</h2>
          <button
            type="button"
            className="mt-2 rounded-md border px-3 py-2"
            onClick={() => {
              leaveConversation()
              setCurrentChat(null)
            }}
          >
            New Chat
          </button>
        </div>
        <div
          data-testid="history-scroll"
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={(event) => {
            const panel = event.currentTarget
            if (
              panel.scrollHeight - panel.scrollTop - panel.clientHeight <= 8 &&
              history.hasNextPage &&
              !fetchingNext.current &&
              !history.isFetching &&
              !history.isFetchNextPageError
            ) {
              fetchingNext.current = true
              void history.fetchNextPage().finally(() => {
                fetchingNext.current = false
              })
            }
          }}
        >
          {history.isPending && (
            <p role="status" className="p-4">
              Loading chat history…
            </p>
          )}
          {history.isError && !history.isFetchNextPageError && (
            <div role="alert" className="p-4">
              Could not load chat history.
              <button type="button" onClick={() => history.refetch()}>
                Retry chat history
              </button>
            </div>
          )}
          {history.isSuccess && chats.length === 0 && (
            <p className="p-4">No saved chats</p>
          )}
          <div data-testid="history-list">
            {chats.map((chat) => (
              <div
                key={chat.id}
                data-chat-id={chat.id}
                className="flex h-20 items-center gap-2 border-b px-3 hover:bg-muted"
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate py-4 text-left"
                  onClick={() => {
                    leaveConversation()
                    setCurrentChat(chat)
                  }}
                >
                  {chat.title}
                </button>
                <DeleteChat
                  chat={chat}
                  compact
                  triggerLabel={`Delete ${chat.title}`}
                  onDeleted={deletedChat}
                  onError={setMutationError}
                />
              </div>
            ))}
          </div>
          {history.isFetchNextPageError && (
            <div role="alert" className="p-4">
              Could not load more chats.
              <button
                type="button"
                disabled={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
              >
                Retry next history page
              </button>
            </div>
          )}
        </div>
      </aside>
      <section
        aria-label="Conversation"
        className="flex min-h-0 min-w-0 flex-col"
      >
        <header className="border-b p-4">
          <h1 data-testid="current-chat-title">
            {currentChat?.title ?? "New chat"}
          </h1>
          {currentChat && (
            <RenameChat
              chat={currentChat}
              onError={setMutationError}
              onRenamed={(chat) => {
                setCurrentChat(chat)
                setMutationError("")
                void queryClient.invalidateQueries({
                  queryKey: ["chats", user?.id],
                })
              }}
            />
          )}
          {currentChat && (
            <DeleteChat
              chat={currentChat}
              onDeleted={deletedChat}
              onError={setMutationError}
            />
          )}
          {mutationError && (
            <p role="alert" className="text-destructive">
              {mutationError}
            </p>
          )}
        </header>
        <div
          data-testid="conversation-messages"
          className="min-h-0 flex-1 overflow-y-auto p-4"
        >
          {currentChat &&
            messages.map((message) => (
              <ConversationMessage key={message.id} message={message} />
            ))}
          {currentChat && !streaming && conversation.isPending && (
            <p role="status">Loading conversation…</p>
          )}
          {currentChat && conversation.isError && (
            <div role="alert">
              Could not load conversation.
              <button type="button" onClick={() => conversation.refetch()}>
                Retry conversation
              </button>
            </div>
          )}
        </div>
        <div className="border-t p-4">
          {sendError && (
            <p role="alert" className="mb-2 text-destructive">
              {sendError}
            </p>
          )}
          <textarea
            aria-label="Conversation composer"
            className="w-full resize-none rounded-md border p-3"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={() => {
              composing.current = false
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !composing.current &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault()
                void submit()
              }
            }}
          />
          <button
            aria-label="Send message"
            type="button"
            disabled={
              streaming ||
              !draft.trim() ||
              Boolean(currentChat && conversation.isPending)
            }
            className="mt-2 rounded-md bg-primary p-2 text-primary-foreground disabled:opacity-50"
            onClick={() => void submit()}
          >
            <Send className="size-4" />
          </button>
        </div>
      </section>
      <aside aria-label="Context panel" className="border-l" />
    </section>
  )
}
