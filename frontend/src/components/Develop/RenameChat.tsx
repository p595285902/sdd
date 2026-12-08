import { useState } from "react"

import type { ChatPublic } from "@/client"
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
import { chatRequest } from "./api"

export function RenameChat({
  chat,
  onRenamed,
  onError,
}: {
  chat: ChatPublic
  onRenamed: (chat: ChatPublic) => void
  onError: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState("")
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  async function save() {
    if (!title.trim()) {
      setError("Title must not be blank")
      return
    }
    setSaving(true)
    try {
      const renamed = await chatRequest<ChatPublic>(`/${chat.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: title.trim() }),
      })
      onRenamed(renamed)
      setOpen(false)
    } catch {
      onError("Could not save the chat title.")
      setOpen(false)
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setTitle(chat.title)
          setError("")
          setOpen(true)
        }}
      >
        Rename chat
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename chat</DialogTitle>
              <DialogDescription>
                Change the title of {chat.title}.
              </DialogDescription>
            </DialogHeader>
            <label htmlFor="chat-title" className="mt-4 block">
              Chat title
            </label>
            <Input
              id="chat-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <DialogFooter className="mt-4">
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                Save title
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
