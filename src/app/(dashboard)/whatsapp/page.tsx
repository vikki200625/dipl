"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { AlertTriangle, Check, CheckCheck, LayoutTemplate, MessageCircle, Search, Send, X } from "lucide-react";
import { apiFetch, apiPost } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { timeAgo } from "@/lib/format";

interface Conversation {
  phone: string;
  contactName?: string;
  lastMessageAt: string;
  lastText: string;
  lastDirection: "in" | "out";
  lastStatus: string;
  count: number;
}

interface Message {
  _id: string;
  direction: "in" | "out";
  type: string;
  text: string;
  status: string;
  error?: string;
  sentByName?: string;
  createdAt: string;
}

function displayPhone(phone: string) {
  if (phone.length === 12 && phone.startsWith("91")) {
    const n = phone.slice(2);
    return `+91 ${n.slice(0, 5)} ${n.slice(5)}`;
  }
  return `+${phone}`;
}

function displayName(c: { phone: string; contactName?: string }) {
  return c.contactName || displayPhone(c.phone);
}

function StatusTick({ status }: { status: string }) {
  if (status === "failed") return <AlertTriangle className="h-3 w-3 text-[#b3463f]" strokeWidth={2} />;
  if (status === "read") return <CheckCheck className="h-3 w-3 text-brand-500" strokeWidth={2} />;
  if (status === "delivered") return <CheckCheck className="h-3 w-3 text-ink-400" strokeWidth={2} />;
  return <Check className="h-3 w-3 text-ink-400" strokeWidth={2} />;
}

const timeOnly = (d: string) => new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

export default function WhatsAppPage() {
  const canSend = usePermission("settings.edit");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [configured, setConfigured] = useState(true);
  const [loadingConvos, setLoadingConvos] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [selectedPhone, setSelectedPhone] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [newPhone, setNewPhone] = useState("");
  const [templateMode, setTemplateMode] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateLang, setTemplateLang] = useState("en");
  const [templateParams, setTemplateParams] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(async (search: string) => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    const json = await apiFetch(`/api/whatsapp/conversations?${params}`);
    if (json.success !== false) {
      setConversations(json.data.conversations ?? []);
      setConfigured(json.data.configured ?? true);
    }
    setLoadingConvos(false);
  }, []);

  const loadMessages = useCallback(async (phone: string) => {
    const json = await apiFetch(`/api/whatsapp/messages?phone=${phone}`);
    if (json.success !== false) setMessages(json.data ?? []);
  }, []);

  useEffect(() => {
    loadConversations(searchInput);
    const id = setInterval(() => loadConversations(searchInput), 10000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  useEffect(() => {
    if (!selectedPhone) return;
    setLoadingMessages(true);
    loadMessages(selectedPhone).finally(() => setLoadingMessages(false));
    const id = setInterval(() => loadMessages(selectedPhone), 4000);
    return () => clearInterval(id);
  }, [selectedPhone, loadMessages]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  function openConversation(phone: string) {
    setSelectedPhone(phone);
    setMessages([]);
    setSendError(null);
    setTemplateMode(false);
  }

  function openNewChat() {
    const digits = newPhone.replace(/\D/g, "");
    if (digits.length < 10) return;
    const normalized = digits.length === 10 ? `91${digits}` : digits;
    openConversation(normalized);
    setNewPhone("");
  }

  async function handleSend() {
    const text = draft.trim();
    if (!selectedPhone || !text || sending) return;
    setSending(true);
    setSendError(null);
    const json = await apiPost("/api/whatsapp/messages", { phone: selectedPhone, text });
    setSending(false);
    if (json.success === false) {
      setSendError(json.error?.message ?? "Could not send message");
      return;
    }
    setDraft("");
    loadMessages(selectedPhone);
    loadConversations(searchInput);
  }

  async function handleSendTemplate() {
    const name = templateName.trim();
    if (!selectedPhone || !name || sending) return;
    setSending(true);
    setSendError(null);
    const params = templateParams
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    const json = await apiPost("/api/whatsapp/messages", {
      phone: selectedPhone,
      mode: "template",
      templateName: name,
      languageCode: templateLang.trim() || "en",
      params,
    });
    setSending(false);
    if (json.success === false) {
      setSendError(json.error?.message ?? "Could not send template");
      return;
    }
    setTemplateParams("");
    loadMessages(selectedPhone);
    loadConversations(searchInput);
  }

  const selected = conversations.find((c) => c.phone === selectedPhone);

  return (
    <div className="flex h-full min-h-0">
      <div className="w-[300px] shrink-0 border-r border-paper-200 flex flex-col min-h-0 bg-paper-50">
        <div className="px-4 pt-5 pb-3 border-b border-paper-200 shrink-0">
          <div className="kicker">Operate · whatsapp</div>
          <h1 className="font-serif text-[22px] text-ink-900 mt-0.5">Chats</h1>
        </div>

        <div className="px-3 py-2.5 border-b border-paper-200 shrink-0 space-y-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              placeholder="Search chats…"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="field w-full !pl-8 !text-[13px]"
            />
          </div>
          {canSend && (
            <div className="flex items-center gap-1.5">
              <input
                type="tel"
                placeholder="New number (e.g. 98765 43210)"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && openNewChat()}
                className="field w-full !text-[13px]"
              />
              <button type="button" onClick={openNewChat} className="btn-ghost shrink-0 !px-2.5 !py-2" aria-label="Start chat">
                <MessageCircle className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto">
          {loadingConvos ? (
            <div className="p-4 text-[12.5px] text-ink-400">Loading…</div>
          ) : conversations.length === 0 ? (
            <div className="p-4 text-[12.5px] text-ink-400">
              No conversations yet.{canSend && " Enter a number above to message someone."}
            </div>
          ) : (
            conversations.map((c) => (
              <button
                key={c.phone}
                type="button"
                onClick={() => openConversation(c.phone)}
                className={clsx(
                  "w-full text-left px-4 py-3 border-b border-paper-200 transition-colors",
                  selectedPhone === c.phone ? "bg-paper-200" : "hover:bg-paper-100"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-medium text-ink-900 truncate">{displayName(c)}</span>
                  <span className="text-[11px] text-ink-400 shrink-0">{timeAgo(c.lastMessageAt)}</span>
                </div>
                <div className="flex items-center gap-1 mt-0.5">
                  {c.lastDirection === "out" && <StatusTick status={c.lastStatus} />}
                  <span className="text-[12px] text-ink-500 truncate">{c.lastText || `[${c.lastStatus}]`}</span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      <div className="flex-1 flex flex-col min-h-0 bg-paper-100">
        {!configured && (
          <div className="shrink-0 flex items-center gap-2 bg-[#b3463f]/10 border-b border-[#b3463f]/25 px-4 py-2 text-[12.5px] text-[#8a3630]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            WhatsApp sending is not configured — WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID are not set, so messages cannot
            be sent yet. Incoming messages shown below are still logged.
          </div>
        )}

        {!selectedPhone ? (
          <div className="flex-1 grid place-items-center text-ink-400">
            <div className="text-center">
              <MessageCircle className="h-8 w-8 mx-auto mb-2" strokeWidth={1.5} />
              <p className="text-[13.5px]">Select a chat, or enter a number to message someone new.</p>
            </div>
          </div>
        ) : (
          <>
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-paper-200 bg-paper-50">
              <div className="min-w-0">
                <div className="text-[14px] font-medium text-ink-900 truncate">
                  {selected ? displayName(selected) : displayPhone(selectedPhone)}
                </div>
                {selected?.contactName && <div className="text-[11.5px] text-ink-400">{displayPhone(selectedPhone)}</div>}
              </div>
              <button
                type="button"
                onClick={() => setSelectedPhone(null)}
                aria-label="Close chat"
                className="p-1.5 text-ink-400 hover:bg-paper-200 hover:text-ink-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-2.5">
              {loadingMessages && messages.length === 0 ? (
                <div className="text-[12.5px] text-ink-400">Loading…</div>
              ) : messages.length === 0 ? (
                <div className="text-[12.5px] text-ink-400">
                  No messages yet with {displayPhone(selectedPhone)}. Send the first one below.
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m._id} className={clsx("flex", m.direction === "out" ? "justify-end" : "justify-start")}>
                    <div
                      className={clsx(
                        "max-w-[70%] px-3 py-2",
                        m.direction === "out" ? "bg-ink-900 text-paper-50" : "bg-paper-50 border border-paper-300 text-ink-900"
                      )}
                    >
                      <div className="text-[13.5px] leading-relaxed whitespace-pre-wrap break-words">{m.text || `[${m.type}]`}</div>
                      <div
                        className={clsx(
                          "flex items-center gap-1 mt-1 text-[10.5px]",
                          m.direction === "out" ? "text-paper-300 justify-end" : "text-ink-400"
                        )}
                      >
                        {m.sentByName && <span className="truncate">{m.sentByName} · </span>}
                        <span>{timeOnly(m.createdAt)}</span>
                        {m.direction === "out" && <StatusTick status={m.status} />}
                      </div>
                      {m.status === "failed" && m.error && (
                        <div className="mt-1 text-[11px] text-[#e2a39d]">{m.error}</div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="shrink-0 border-t border-paper-200 bg-paper-50 p-3">
              {sendError && <div className="mb-2 text-[12px] text-[#b3463f]">{sendError}</div>}

              {!canSend ? (
                <p className="text-[12.5px] text-ink-400">You can read these chats but not send messages.</p>
              ) : templateMode ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-400">
                      Send a template — reaches someone outside the 24h window
                    </span>
                    <button
                      type="button"
                      onClick={() => setTemplateMode(false)}
                      className="text-[11.5px] text-ink-500 hover:text-ink-900"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Template name (e.g. material_in_transit)"
                      value={templateName}
                      onChange={(e) => setTemplateName(e.target.value)}
                      className="field flex-1 !text-[13px]"
                    />
                    <input
                      type="text"
                      placeholder="Lang"
                      value={templateLang}
                      onChange={(e) => setTemplateLang(e.target.value)}
                      className="field w-20 shrink-0 !text-[13px]"
                    />
                  </div>
                  <div className="flex items-end gap-2">
                    <input
                      type="text"
                      placeholder="Body variables, comma separated (leave blank if none)"
                      value={templateParams}
                      onChange={(e) => setTemplateParams(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleSendTemplate()}
                      className="field flex-1 !text-[13.5px]"
                    />
                    <button
                      type="button"
                      onClick={handleSendTemplate}
                      disabled={sending || !templateName.trim()}
                      className="btn-primary !px-3 !py-2.5 disabled:cursor-not-allowed disabled:opacity-50"
                      aria-label="Send template"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() => setTemplateMode(true)}
                    className="btn-ghost shrink-0 !px-2.5 !py-2.5"
                    aria-label="Send a template"
                    title="Send a template"
                  >
                    <LayoutTemplate className="h-4 w-4" />
                  </button>
                  <textarea
                    rows={1}
                    placeholder="Type a message…"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    className="field flex-1 !text-[13.5px] resize-none max-h-32"
                  />
                  <button
                    type="button"
                    onClick={handleSend}
                    disabled={sending || !draft.trim()}
                    className="btn-primary !px-3 !py-2.5 disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label="Send"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
