"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, type Citation, type Conversation, type DocumentItem, type Message, type User } from "@/lib/api";
import { Chat } from "./Chat";
import { ConfirmDialog } from "./ConfirmDialog";
import { DocumentsPanel } from "./DocumentsPanel";
import { SourceViewer } from "./SourceViewer";

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<string | null>(null); // question being answered
  const [chatError, setChatError] = useState<string | null>(null);
  const [scope, setScope] = useState<string[]>([]); // selected document ids; empty = all
  const [source, setSource] = useState<Citation | null>(null);
  const [showDocs, setShowDocs] = useState(false); // small screens
  const [confirmAccountDelete, setConfirmAccountDelete] = useState(false);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else throw err;
    },
    [router],
  );

  const loadDocuments = useCallback(async () => {
    try {
      const { documents } = await api.get<{ documents: DocumentItem[] }>("/documents");
      setDocuments(documents);
      // Drop deleted documents from the search scope.
      setScope((s) => s.filter((id) => documents.some((d) => d.id === id && d.status === "ready")));
    } catch (err) {
      handleAuthError(err);
    }
  }, [handleAuthError]);

  const loadConversations = useCallback(async () => {
    const { conversations } = await api.get<{ conversations: Conversation[] }>("/conversations");
    setConversations(conversations);
  }, []);

  const openConversation = useCallback(async (id: string) => {
    setActiveId(id);
    setChatError(null);
    setSource(null);
    const data = await api.get<{ messages: Message[] }>(`/conversations/${id}`);
    setMessages(data.messages);
  }, []);

  useEffect(() => {
    api
      .get<{ user: User }>("/auth/me")
      .then(({ user }) => {
        setUser(user);
        return Promise.all([loadDocuments(), loadConversations()]);
      })
      .catch(handleAuthError);
  }, [handleAuthError, loadConversations, loadDocuments]);

  // Poll while anything is still processing.
  const processing = documents.some((d) => d.status === "queued" || d.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocuments, 2000);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  const readyDocs = useMemo(() => documents.filter((d) => d.status === "ready"), [documents]);

  async function ask(question: string) {
    setChatError(null);
    setPending(question);
    try {
      let id = activeId;
      if (!id) {
        const { conversation } = await api.post<{ conversation: Conversation }>("/conversations");
        id = conversation.id;
        setActiveId(id);
        setMessages([]);
      }
      const res = await api.post<{ question: Message; answer: Message }>(`/conversations/${id}/messages`, {
        content: question,
        documentIds: scope.length ? scope : undefined,
      });
      setMessages((m) => [...m, { ...res.question, citations: [] }, res.answer]);
      loadConversations();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return router.replace("/login");
      setChatError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setPending(null);
    }
  }

  function newChat() {
    setActiveId(null);
    setMessages([]);
    setChatError(null);
    setSource(null);
  }

  async function deleteConversation(id: string) {
    await api.del(`/conversations/${id}`);
    if (id === activeId) newChat();
    loadConversations();
  }

  async function onDocumentDeleted() {
    await loadDocuments();
    setSource(null);
    // Answers that used the document were redacted server-side; refresh the open chat.
    if (activeId) await openConversation(activeId);
  }

  async function logout() {
    await api.post("/auth/logout");
    router.replace("/login");
  }

  async function deleteAccount() {
    await api.del("/auth/me");
    router.replace("/signup");
  }

  if (!user) {
    return <div className="flex h-full items-center justify-center text-sm text-stone-500">Loading…</div>;
  }

  return (
    <div className="flex h-full">
      {/* Conversations */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-stone-200 bg-white md:flex">
        <div className="flex items-center gap-2 px-4 py-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-stone-900 text-sm font-semibold text-white">D</div>
          <span className="font-semibold">DocChat</span>
        </div>
        <div className="px-3">
          <button onClick={newChat} className="w-full rounded-md border border-stone-300 px-3 py-2 text-left text-sm font-medium hover:bg-stone-50">
            + New chat
          </button>
        </div>
        <nav className="mt-3 flex-1 overflow-y-auto px-2" aria-label="Conversations">
          {conversations.length === 0 && <p className="px-2 py-2 text-xs text-stone-500">Your chats will appear here.</p>}
          {conversations.map((c) => (
            <div key={c.id} className={`group flex items-center rounded-md ${c.id === activeId ? "bg-stone-100" : "hover:bg-stone-50"}`}>
              <button onClick={() => openConversation(c.id)} className="min-w-0 flex-1 truncate px-2 py-2 text-left text-sm" title={c.title}>
                {c.title}
              </button>
              <button
                onClick={() => deleteConversation(c.id)}
                className="mr-1 hidden rounded px-1.5 text-stone-400 hover:text-red-600 group-hover:block"
                aria-label={`Delete chat ${c.title}`}
                title="Delete chat"
              >
                ×
              </button>
            </div>
          ))}
        </nav>
        <div className="border-t border-stone-200 p-3 text-sm">
          <p className="truncate text-stone-600" title={user.email}>{user.email}</p>
          <div className="mt-2 flex gap-3 text-xs">
            <button onClick={logout} className="text-stone-600 hover:text-stone-900 hover:underline">Sign out</button>
            <button onClick={() => setConfirmAccountDelete(true)} className="text-stone-500 hover:text-red-600 hover:underline">Delete account</button>
          </div>
        </div>
      </aside>

      {/* Chat */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-stone-200 bg-white px-4 py-3 md:hidden">
          <button onClick={newChat} className="text-sm font-medium">+ New chat</button>
          <button onClick={() => setShowDocs((s) => !s)} className="text-sm font-medium">Documents ({documents.length})</button>
        </header>
        <Chat
          messages={messages}
          pending={pending}
          error={chatError}
          documents={documents}
          readyCount={readyDocs.length}
          scope={scope}
          onClearScope={() => setScope([])}
          onAsk={ask}
          onCitation={(c) => {
            setSource(c);
            setShowDocs(true);
          }}
        />
      </main>

      {/* Documents / source */}
      <aside
        className={`${showDocs ? "fixed inset-0 z-20 flex" : "hidden"} w-full flex-col border-l border-stone-200 bg-white md:static md:flex md:w-[380px] md:shrink-0`}
      >
        <button onClick={() => setShowDocs(false)} className="border-b border-stone-200 px-4 py-2 text-left text-sm md:hidden">
          ← Back to chat
        </button>
        {source ? (
          <SourceViewer citation={source} onClose={() => setSource(null)} />
        ) : (
          <DocumentsPanel
            documents={documents}
            scope={scope}
            onScopeChange={setScope}
            onChanged={loadDocuments}
            onDeleted={onDocumentDeleted}
            onAsk={(q) => {
              setShowDocs(false);
              ask(q);
            }}
          />
        )}
      </aside>

      <ConfirmDialog
        open={confirmAccountDelete}
        title="Delete your account?"
        body="This permanently deletes your account, every document, all extracted text and all chats. This can't be undone."
        confirmLabel="Delete everything"
        danger
        onCancel={() => setConfirmAccountDelete(false)}
        onConfirm={deleteAccount}
      />
    </div>
  );
}
