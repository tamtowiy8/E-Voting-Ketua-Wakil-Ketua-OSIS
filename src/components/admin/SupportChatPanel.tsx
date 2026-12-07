import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Mail, MessageSquare, Send, ShieldCheck } from 'lucide-react';
import type { ChatSenderRole, SchoolAccount, SupportChatMessage } from '../../types/evoting';

interface SupportChatPanelProps {
  mode: 'SCHOOL' | 'MASTER';
  activeSchool: SchoolAccount | null;
  schools: SchoolAccount[];
  messages: SupportChatMessage[];
  senderName: string;
  initialSelectedSchoolId?: string | null;
  onSendMessage: (params: {
    schoolId: string;
    schoolName: string;
    senderRole: ChatSenderRole;
    senderName: string;
    message: string;
  }) => Promise<boolean>;
  onMarkRead: (params: { schoolId: string; readerRole: ChatSenderRole }) => Promise<void> | void;
}

function formatChatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SupportChatPanel({
  mode,
  activeSchool,
  schools,
  messages,
  senderName,
  initialSelectedSchoolId,
  onSendMessage,
  onMarkRead,
}: SupportChatPanelProps) {
  const verifiedSchools = useMemo(
    () => schools.filter((s) => s.status === 'verified'),
    [schools]
  );

  const threadSummaries = useMemo(() => {
    const map = new Map<
      string,
      {
        schoolId: string;
        schoolName: string;
        unreadCount: number;
        lastMessage?: SupportChatMessage;
      }
    >();

    for (const s of verifiedSchools) {
      map.set(s.id, {
        schoolId: s.id,
        schoolName: s.schoolName,
        unreadCount: 0,
      });
    }

    for (const m of messages) {
      const existing = map.get(m.schoolId) || {
        schoolId: m.schoolId,
        schoolName: m.schoolName || 'Sekolah',
        unreadCount: 0,
      };
      if (m.senderRole === 'SCHOOL_ADMIN' && !m.readByMaster) {
        existing.unreadCount += 1;
      }
      if (
        !existing.lastMessage ||
        Date.parse(m.createdAt) >= Date.parse(existing.lastMessage.createdAt)
      ) {
        existing.lastMessage = m;
      }
      map.set(m.schoolId, existing);
    }

    return Array.from(map.values()).sort((a, b) => {
      if (b.unreadCount !== a.unreadCount) return b.unreadCount - a.unreadCount;
      const bTs = b.lastMessage ? Date.parse(b.lastMessage.createdAt) : 0;
      const aTs = a.lastMessage ? Date.parse(a.lastMessage.createdAt) : 0;
      return bTs - aTs;
    });
  }, [messages, verifiedSchools]);

  const [selectedSchoolId, setSelectedSchoolId] = useState<string>(
    () =>
      (mode === 'MASTER'
        ? initialSelectedSchoolId || threadSummaries[0]?.schoolId || activeSchool?.id
        : activeSchool?.id) || ''
  );
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (mode === 'SCHOOL' && activeSchool?.id) {
      setSelectedSchoolId(activeSchool.id);
    } else if (mode === 'MASTER' && initialSelectedSchoolId) {
      setSelectedSchoolId(initialSelectedSchoolId);
    } else if (mode === 'MASTER' && !selectedSchoolId && threadSummaries[0]) {
      setSelectedSchoolId(threadSummaries[0].schoolId);
    }
  }, [mode, activeSchool?.id, initialSelectedSchoolId, selectedSchoolId, threadSummaries]);

  const currentSchoolId =
    mode === 'SCHOOL' ? activeSchool?.id || selectedSchoolId : selectedSchoolId;
  const currentSchoolName =
    schools.find((s) => s.id === currentSchoolId)?.schoolName ||
    activeSchool?.schoolName ||
    'Sekolah';

  const activeThreadMessages = useMemo(
    () =>
      messages
        .filter((m) => m.schoolId === currentSchoolId)
        .slice()
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
    [messages, currentSchoolId]
  );

  useEffect(() => {
    if (!currentSchoolId) return;
    const readerRole: ChatSenderRole = mode === 'MASTER' ? 'MASTER_ADMIN' : 'SCHOOL_ADMIN';
    const hasUnread = activeThreadMessages.some((m) =>
      readerRole === 'MASTER_ADMIN' ? !m.readByMaster : !m.readBySchool
    );
    if (hasUnread) {
      void onMarkRead({ schoolId: currentSchoolId, readerRole });
    }
  }, [activeThreadMessages, currentSchoolId, mode, onMarkRead]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeThreadMessages.length, currentSchoolId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean || !currentSchoolId || isSending) return;
    setIsSending(true);
    try {
      const ok = await onSendMessage({
        schoolId: currentSchoolId,
        schoolName: currentSchoolName,
        senderRole: mode === 'MASTER' ? 'MASTER_ADMIN' : 'SCHOOL_ADMIN',
        senderName,
        message: clean,
      });
      if (ok) {
        setDraft('');
      }
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div
      className="bg-white border border-slate-200 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[540px]"
      data-testid={mode === 'MASTER' ? 'master-complaints-chat' : 'school-support-chat'}
    >
      {mode === 'MASTER' && (
        <aside className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/70 flex flex-col">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center gap-2">
            <Mail className="w-4 h-4 text-[var(--app-secondary)]" aria-hidden="true" />
            <h2 className="text-sm font-extrabold text-slate-900">Pengaduan &amp; Pesan Sekolah</h2>
          </div>

          <div className="divide-y divide-slate-200/70 overflow-y-auto max-h-[300px] lg:max-h-[540px]">
            {threadSummaries.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">Belum ada sekolah terdaftar.</p>
            ) : (
              threadSummaries.map((t) => {
                const active = t.schoolId === currentSchoolId;
                return (
                  <button
                    key={t.schoolId}
                    type="button"
                    data-testid={`chat-thread-${t.schoolId}`}
                    onClick={() => setSelectedSchoolId(t.schoolId)}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                      active ? 'bg-white border-l-2 border-[var(--app-primary)]' : 'hover:bg-white/70'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-slate-900 truncate">
                        {t.schoolName}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {t.lastMessage ? t.lastMessage.message : 'Belum ada percakapan'}
                      </p>
                    </div>
                    {t.unreadCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-black tabular-nums shrink-0">
                        {t.unreadCount}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </aside>
      )}

      <div className={`${mode === 'MASTER' ? 'lg:col-span-8' : 'lg:col-span-12'} flex flex-col`}>
        {/* Conversation Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--app-primary)]/10 text-[var(--app-primary)] flex items-center justify-center shrink-0">
              {mode === 'SCHOOL' ? (
                <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              ) : (
                <MessageSquare className="w-5 h-5" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-slate-900 truncate">
                {mode === 'SCHOOL'
                  ? 'Hubungi Master Admin (Bantuan & Pengaduan)'
                  : `Percakapan dengan ${currentSchoolName}`}
              </h2>
              <p className="text-[11px] text-slate-500 truncate">
                {mode === 'SCHOOL'
                  ? 'Sampaikan pertanyaan, kendala teknis, atau pengaduan langsung ke Master Admin.'
                  : 'Balas pengaduan atau pertanyaan resmi dari Admin Sekolah secara real-time.'}
              </p>
            </div>
          </div>
        </div>

        {/* Message List */}
        <div className="flex-1 p-5 space-y-3 overflow-y-auto max-h-[420px] bg-slate-50/50">
          {activeThreadMessages.length === 0 ? (
            <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center text-slate-500 space-y-2">
              <MessageSquare className="w-8 h-8 text-slate-300" aria-hidden="true" />
              <p className="text-xs font-semibold">
                Belum ada pesan. Mulailah percakapan melalui kolom di bawah ini.
              </p>
            </div>
          ) : (
            activeThreadMessages.map((msg) => {
              const isMine =
                (mode === 'MASTER' && msg.senderRole === 'MASTER_ADMIN') ||
                (mode === 'SCHOOL' && msg.senderRole === 'SCHOOL_ADMIN');
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[82%] sm:max-w-[70%] rounded-2xl px-4 py-2.5 text-xs sm:text-sm leading-relaxed shadow-xs ${
                      isMine
                        ? 'bg-[var(--app-primary)] text-white rounded-br-sm'
                        : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm'
                    }`}
                  >
                    <p
                      className={`text-[10px] font-bold mb-1 ${
                        isMine ? 'text-white/75' : 'text-slate-500'
                      }`}
                    >
                      {msg.senderName} ·{' '}
                      {msg.senderRole === 'MASTER_ADMIN' ? 'Master Admin' : 'Admin Sekolah'}
                    </p>
                    <p className="whitespace-pre-wrap break-words">{msg.message}</p>
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 px-1 tabular-nums">
                    {formatChatTime(msg.createdAt)}
                  </span>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        {/* Input Form */}
        <form
          onSubmit={handleSubmit}
          className="p-4 border-t border-slate-200 bg-white flex items-center gap-2.5"
        >
          <input
            type="text"
            data-testid="support-chat-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              mode === 'SCHOOL'
                ? 'Tulis pesan atau pengaduan ke Master Admin...'
                : 'Tulis balasan untuk Admin Sekolah...'
            }
            className="flex-1 h-11 px-4 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--app-primary)]/20"
          />
          <button
            type="submit"
            data-testid="support-chat-send-btn"
            disabled={!draft.trim() || !currentSchoolId || isSending}
            className="inline-flex items-center gap-2 h-11 px-4 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-60 text-white text-xs sm:text-sm font-bold cursor-pointer whitespace-nowrap shrink-0"
          >
            {isSending ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="w-4 h-4" aria-hidden="true" />
            )}
            <span>Kirim</span>
          </button>
        </form>
      </div>
    </div>
  );
}
