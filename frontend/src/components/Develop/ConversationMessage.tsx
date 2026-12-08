import Markdown from "react-markdown"

import type { ChatMessagePublic } from "@/client"

export function ConversationMessage({
  message,
}: {
  message: ChatMessagePublic
}) {
  const isUser = message.role === "user"
  return (
    <div
      data-testid="conversation-message"
      data-message-id={message.id}
      data-role={message.role}
      data-state={message.state}
      data-content={message.content}
      className={`mb-4 flex ${isUser ? "justify-end" : "justify-start"}`}
    >
      <article
        className={`max-w-[80%] rounded-lg p-3 ${isUser ? "bg-primary text-primary-foreground" : "bg-muted"}`}
      >
        <div data-testid="message-content" className="break-words">
          {isUser ? (
            <span className="whitespace-pre-wrap">{message.content}</span>
          ) : (
            <Markdown
              skipHtml
              components={{
                h1: ({ children }) => (
                  <h1 className="mb-3 text-2xl font-semibold">{children}</h1>
                ),
                h2: ({ children }) => (
                  <h2 className="mb-2 text-xl font-semibold">{children}</h2>
                ),
                p: ({ children }) => (
                  <p className="my-3 leading-relaxed">{children}</p>
                ),
              }}
            >
              {message.content}
            </Markdown>
          )}
        </div>
        {message.state === "streaming" && (
          <p role="status" className="mt-2 text-xs">
            Responding…
          </p>
        )}
        {message.state === "interrupted" && (
          <p className="mt-2 text-xs">Response interrupted — incomplete</p>
        )}
      </article>
    </div>
  )
}
