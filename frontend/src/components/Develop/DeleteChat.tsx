import { Trash2 } from "lucide-react"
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
import { chatRequest } from "./api"

export function DeleteChat({
  chat,
  onDeleted,
  onError,
  triggerLabel = "Delete chat",
  compact = false,
}: {
  chat: ChatPublic
  onDeleted: (id: string) => void
  onError: (message: string) => void
  triggerLabel?: string
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  async function remove() {
    setDeleting(true)
    try {
      await chatRequest(`/${chat.id}`, { method: "DELETE" })
      onDeleted(chat.id)
      setOpen(false)
    } catch {
      onError("Could not delete the chat.")
      setOpen(false)
    } finally {
      setDeleting(false)
    }
  }
  return (
    <>
      <Button
        variant="outline"
        aria-label={triggerLabel}
        className={compact ? "size-8 shrink-0" : undefined}
        onClick={() => setOpen(true)}
      >
        {compact ? <Trash2 className="size-4" /> : triggerLabel}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete chat</DialogTitle>
            <DialogDescription>
              Delete “{chat.title}” and its conversation? This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => void remove()}
            >
              Delete chat
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
