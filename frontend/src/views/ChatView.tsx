import React, { useEffect, useState, useRef, useCallback } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { CloudSyncService } from '../services/cloud-sync-service';
import {
  AiConversationalService,
  ChatAttachment,
  ChatThreadSummary,
  PersistedChatMessage,
} from '../services/ai-conversational-service';
import {
  DOC_ONLY_IMPORT_ACCEPT,
  prepareDocumentOrImageForUpload,
} from '../security/document-upload-validator';

interface ChatViewProps {
  context: WorkspaceContext;
}

function formatThreadDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();
  if (sameDay) {
    return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getDate() === yesterday.getDate() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getFullYear() === yesterday.getFullYear();
  if (isYesterday) {
    return 'Ontem';
  }
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function formatMessageTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export const ChatView: React.FC<ChatViewProps> = ({ context }) => {
  const scope: 'personal' | 'corporate' = context.type === 'CORPORATE' ? 'corporate' : 'personal';
  const envLabel = context.type === 'CORPORATE' ? 'Minha Empresa' : 'Meu Trabalho';

  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<PersistedChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [isLoadingThreads, setIsLoadingThreads] = useState(true);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<ChatAttachment | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [isAttachMenuOpen, setIsAttachMenuOpen] = useState<boolean>(false);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 960 : false
  );
  const [mobileShowList, setMobileShowList] = useState<boolean>(false);
  const [hoveredThreadId, setHoveredThreadId] = useState<string | null>(null);
  const [openMenuThreadId, setOpenMenuThreadId] = useState<string | null>(null);
  const [renamingThread, setRenamingThread] = useState<ChatThreadSummary | null>(null);
  const [renameInput, setRenameInput] = useState<string>('');
  const [isSavingRename, setIsSavingRename] = useState<boolean>(false);
  const [deletingThread, setDeletingThread] = useState<ChatThreadSummary | null>(null);
  const [isDeletingThread, setIsDeletingThread] = useState<boolean>(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const threadMenuContainerRef = useRef<HTMLDivElement | null>(null);

  const sortThreadsList = useCallback((list: ChatThreadSummary[]): ChatThreadSummary[] => {
    return [...list].sort(
      (a, b) =>
        Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
    );
  }, []);

  useEffect(() => {
    const onOutsideClick = (ev: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(ev.target as Node)) {
        setIsAttachMenuOpen(false);
      }
      if (threadMenuContainerRef.current && !threadMenuContainerRef.current.contains(ev.target as Node)) {
        setOpenMenuThreadId(null);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpenMenuThreadId(null);
        if (!isSavingRename) setRenamingThread(null);
        if (!isDeletingThread) setDeletingThread(null);
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onOutsideClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isSavingRename, isDeletingThread]);

  const handleTogglePinThread = async (thr: ChatThreadSummary) => {
    setOpenMenuThreadId(null);
    const nextPinned = !thr.pinned;
    setThreads((prev) =>
      sortThreadsList(prev.map((item) => (item.threadId === thr.threadId ? { ...item, pinned: nextPinned } : item)))
    );
    const updated = await AiConversationalService.updateChatThread(scope, thr.threadId, { pinned: nextPinned });
    if (updated) {
      setThreads((prev) =>
        sortThreadsList(prev.map((item) => (item.threadId === updated.threadId ? updated : item)))
      );
    } else {
      setThreads((prev) =>
        sortThreadsList(prev.map((item) => (item.threadId === thr.threadId ? { ...item, pinned: thr.pinned } : item)))
      );
      setErrorMsg('Não foi possível atualizar a fixação da conversa.');
    }
  };

  const handleOpenRenameModal = (thr: ChatThreadSummary) => {
    setOpenMenuThreadId(null);
    setRenamingThread(thr);
    setRenameInput(thr.title || '');
  };

  const handleConfirmRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingThread || isSavingRename) return;
    const clean = renameInput.trim().slice(0, 80);
    if (!clean) return;
    setIsSavingRename(true);
    try {
      const updated = await AiConversationalService.updateChatThread(scope, renamingThread.threadId, {
        title: clean,
      });
      if (updated) {
        setThreads((prev) =>
          sortThreadsList(prev.map((item) => (item.threadId === updated.threadId ? updated : item)))
        );
        setRenamingThread(null);
      } else {
        setErrorMsg('Não foi possível renomear esta conversa agora.');
      }
    } finally {
      setIsSavingRename(false);
    }
  };

  const handleConfirmDeleteThread = async () => {
    if (!deletingThread || isDeletingThread) return;
    const target = deletingThread;
    setIsDeletingThread(true);
    try {
      const ok = await AiConversationalService.deleteChatThread(scope, target.threadId);
      if (!ok) {
        setErrorMsg('Não foi possível excluir esta conversa agora.');
        return;
      }
      setThreads((prev) => prev.filter((item) => item.threadId !== target.threadId));
      if (activeThreadId === target.threadId) {
        setActiveThreadId(null);
        setMessages([]);
        setPendingAttachment(null);
        setAttachError(null);
      }
      setDeletingThread(null);
    } finally {
      setIsDeletingThread(false);
    }
  };

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const loadThreadMessages = useCallback(
    async (threadId: string) => {
      setIsLoadingMessages(true);
      setErrorMsg(null);
      try {
        const res = await AiConversationalService.getChatThreadHistory(scope, threadId, 30);
        setMessages(res.messages);
      } catch {
        setErrorMsg('Não foi possível carregar as mensagens desta conversa.');
      } finally {
        setIsLoadingMessages(false);
      }
    },
    [scope]
  );

  const loadThreads = useCallback(
    async (preferredThreadId?: string | null) => {
      setIsLoadingThreads(true);
      try {
        const res = await AiConversationalService.listChatThreads(scope, 30);
        setThreads(res.threads);

        const targetId =
          preferredThreadId ||
          (res.activeThreadId && res.threads.some((t) => t.threadId === res.activeThreadId)
            ? res.activeThreadId
            : res.threads[0]?.threadId || res.activeThreadId || null);

        if (targetId) {
          setActiveThreadId(targetId);
          await loadThreadMessages(targetId);
        } else {
          setActiveThreadId(null);
          setMessages([]);
        }
      } finally {
        setIsLoadingThreads(false);
      }
    },
    [scope, loadThreadMessages]
  );

  useEffect(() => {
    setActiveThreadId(null);
    setMessages([]);
    setPendingAttachment(null);
    setAttachError(null);
    setIsAttachMenuOpen(false);
    void loadThreads(null);
  }, [scope, loadThreads]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isSending]);

  const handleSelectThread = async (threadId: string) => {
    setActiveThreadId(threadId);
    setPendingAttachment(null);
    setAttachError(null);
    setIsAttachMenuOpen(false);
    if (isMobile) setMobileShowList(false);
    await loadThreadMessages(threadId);
  };

  const handleNewThread = () => {
    if (isSending) return;
    setErrorMsg(null);
    setPendingAttachment(null);
    setAttachError(null);
    setIsAttachMenuOpen(false);
    setActiveThreadId(null);
    setMessages([]);
    if (isMobile) setMobileShowList(false);
  };

  const handleAttachmentSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setIsAttachMenuOpen(false);
    setAttachError(null);
    if (!file) return;

    try {
      const prepared = await prepareDocumentOrImageForUpload(file);
      if (!prepared.ok) {
        setAttachError(prepared.reason);
        return;
      }

      let previewText: string | undefined;
      if (prepared.mimeType === 'text/plain' || prepared.mimeType === 'text/csv') {
        previewText = await file.text();
      }

      setPendingAttachment({
        fileName: file.name,
        mimeType: prepared.mimeType,
        base64Data: prepared.base64Data,
        previewText,
        previewUrl: prepared.mimeType.startsWith('image/') ? prepared.base64Data : undefined,
      });
    } catch {
      setAttachError('Não foi possível carregar o arquivo selecionado.');
    }
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = inputText.trim();
    const attachmentToSend = pendingAttachment;
    if ((!trimmed && !attachmentToSend) || isSending) return;

    const effectivePrompt =
      trimmed || (attachmentToSend ? `Analise o anexo: ${attachmentToSend.fileName}` : '');

    setErrorMsg(null);
    setAttachError(null);
    setInputText('');
    setIsSending(true);

    const nowIso = new Date().toISOString();
    const optimisticUserMsg: PersistedChatMessage = {
      id: `local-u-${Date.now()}`,
      role: 'user',
      text: attachmentToSend ? `📎 ${attachmentToSend.fileName}\n${effectivePrompt}` : effectivePrompt,
      agentBadge: '',
      createdAt: nowIso,
      threadId: activeThreadId || 'pending',
    };

    const nextHistoryForApi = messages.slice(-8).map((m) => ({
      id: m.id,
      sender: m.role,
      text: m.text,
      timestamp: formatMessageTime(m.createdAt),
    }));

    setMessages((prev) => [...prev, optimisticUserMsg]);

    try {
      await CloudSyncService.ensureWorkspaceHydrated(context.type);
      const snapshot = AiConversationalService.collectActiveWorkspaceSnapshot(context.type);

      // MODO DE PESQUISA NA PLATAFORMA (somente sem anexo e em consultas explícitas aos dados cadastrados)
      if (!attachmentToSend) {
        const localLookup = AiConversationalService.tryHandlePlatformDataLookup(effectivePrompt, snapshot);
        if (localLookup) {
          setMessages((prev) => [
            ...prev,
            {
              id: `local-a-${Date.now()}`,
              role: 'assistant',
              text: localLookup.text,
              agentBadge: localLookup.agentUsed?.badge || 'Alya',
              createdAt: new Date().toISOString(),
              threadId: activeThreadId || 'local',
            },
          ]);
          return;
        }
      }

      const result = await AiConversationalService.callBackendAiProxy(
        effectivePrompt,
        snapshot,
        nextHistoryForApi,
        undefined,
        attachmentToSend || undefined,
        activeThreadId || undefined,
        !activeThreadId
      );

      if (result && (result as { errorCode?: string }).errorCode) {
        if (attachmentToSend) setPendingAttachment(attachmentToSend);
        setErrorMsg(result.text || 'Limite ou restrição atingida ao consultar a IA.');
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
        return;
      }

      if (result && result.text) {
        if (attachmentToSend) setPendingAttachment(null);
        const resolvedThreadId = result.threadId || activeThreadId || 'active';
        const assistantMsg: PersistedChatMessage = {
          id: `local-a-${Date.now()}`,
          role: 'assistant',
          text: result.text,
          agentBadge: result.agentUsed?.badge || 'Alya',
          createdAt: new Date().toISOString(),
          threadId: resolvedThreadId,
        };

        // Se o backend rotacionou de thread (ex.: troca de profissão), sincroniza com o histórico da nova thread
        if (activeThreadId && resolvedThreadId !== activeThreadId) {
          setActiveThreadId(resolvedThreadId);
          setMessages([
            { ...optimisticUserMsg, threadId: resolvedThreadId },
            assistantMsg,
          ]);
        } else {
          setActiveThreadId(resolvedThreadId);
          setMessages((prev) => [...prev, assistantMsg]);
        }

        // Atualiza a lista de conversas para refletir título, preview e ordenação
        const updatedList = await AiConversationalService.listChatThreads(scope, 30);
        setThreads(updatedList.threads);
      } else {
        setErrorMsg('A Alya está temporariamente indisponível. Tente novamente em alguns segundos.');
      }
    } catch {
      setErrorMsg('Erro de conexão ao enviar mensagem. Verifique sua internet e tente novamente.');
    } finally {
      setIsSending(false);
    }
  };

  const activeThreadMeta = threads.find((t) => t.threadId === activeThreadId) || null;

  const renderThreadsPanel = () => (
    <div
      style={{
        width: isMobile ? '100%' : '300px',
        minWidth: isMobile ? 0 : '280px',
        maxWidth: isMobile ? '100%' : '320px',
        height: '100%',
        minHeight: 0,
        flexShrink: isMobile ? 1 : 0,
        backgroundColor: '#121417',
        borderRight: isMobile ? 'none' : '1px solid #1E232B',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '14px 16px',
          borderBottom: '1px solid #1E232B',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          flexShrink: 0,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileShowList(false)}
              style={{
                padding: '6px 10px',
                minHeight: '36px',
                borderRadius: '8px',
                backgroundColor: '#1C1E22',
                border: '1px solid #2C333D',
                color: '#E2E8F0',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              ← Voltar
            </button>
          )}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '15px', fontWeight: 700, color: '#F8FAFC' }}>Conversas</div>
            <div style={{ fontSize: '11px', color: '#94A3B8', marginTop: '2px' }}>{envLabel}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={handleNewThread}
          disabled={isSending}
          style={{
            padding: '8px 12px',
            minHeight: '38px',
            borderRadius: '8px',
            backgroundColor: '#2C4863',
            color: '#FFFFFF',
            border: '1px solid #4A7296',
            fontSize: '12px',
            fontWeight: 700,
            cursor: isSending ? 'not-allowed' : 'pointer',
            opacity: isSending ? 0.6 : 1,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          + Nova conversa
        </button>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          padding: '12px 10px 20px',
          scrollPaddingTop: '12px',
          WebkitOverflowScrolling: 'touch',
        }}
      >
        {isLoadingThreads ? (
          <div style={{ padding: '20px 12px', color: '#94A3B8', fontSize: '13px', textAlign: 'center' }}>
            Carregando conversas...
          </div>
        ) : threads.length === 0 ? (
          <div
            style={{
              padding: '24px 14px',
              color: '#94A3B8',
              fontSize: '13px',
              lineHeight: 1.5,
              textAlign: 'center',
            }}
          >
            Nenhuma conversa salva ainda neste ambiente. Envie uma mensagem aqui ou no <strong>Início</strong> para começar.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {threads.map((thr) => {
              const isSelected = thr.threadId === activeThreadId;
              const isHovered = hoveredThreadId === thr.threadId;
              const isMenuOpen = openMenuThreadId === thr.threadId;
              const showDots = isMobile || isSelected || isHovered || isMenuOpen;

              return (
                <div
                  key={thr.threadId}
                  onMouseEnter={() => setHoveredThreadId(thr.threadId)}
                  onMouseLeave={() => setHoveredThreadId((curr) => (curr === thr.threadId ? null : curr))}
                  ref={isMenuOpen ? threadMenuContainerRef : undefined}
                  style={{
                    position: 'relative',
                    borderRadius: '10px',
                    backgroundColor: isSelected
                      ? 'rgba(44, 72, 99, 0.28)'
                      : isHovered
                      ? 'rgba(255, 255, 255, 0.04)'
                      : 'transparent',
                    border: isSelected ? '1px solid #4A7296' : '1px solid transparent',
                    transition: 'background-color 0.15s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', paddingRight: '6px' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenuThreadId(null);
                        void handleSelectThread(thr.threadId);
                      }}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        textAlign: 'left',
                        padding: '11px 8px 11px 12px',
                        backgroundColor: 'transparent',
                        border: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '6px',
                          marginBottom: '4px',
                        }}
                      >
                        <span
                          style={{
                            fontSize: '13px',
                            fontWeight: 600,
                            color: isSelected ? '#F8FAFC' : '#E2E8F0',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            minWidth: 0,
                          }}
                        >
                          {thr.pinned && (
                            <span title="Conversa fixada" style={{ fontSize: '11px', flexShrink: 0 }}>
                              📌
                            </span>
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {thr.title || 'Conversa'}
                          </span>
                        </span>
                        <span style={{ fontSize: '11px', color: '#64748B', flexShrink: 0 }}>
                          {formatThreadDate(thr.updatedAt)}
                        </span>
                      </div>
                      {thr.lastMessagePreview && (
                        <div
                          style={{
                            fontSize: '12px',
                            color: '#94A3B8',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {thr.lastMessagePreview}
                        </div>
                      )}
                    </button>

                    <button
                      type="button"
                      aria-label={`Ações da conversa ${thr.title || 'Conversa'}`}
                      title="Mais ações"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenuThreadId((curr) => (curr === thr.threadId ? null : thr.threadId));
                      }}
                      style={{
                        width: '28px',
                        height: '28px',
                        borderRadius: '6px',
                        border: isMenuOpen ? '1px solid #4A7296' : '1px solid transparent',
                        backgroundColor: isMenuOpen ? '#1E293B' : 'transparent',
                        color: '#CBD5E1',
                        fontSize: '16px',
                        lineHeight: 1,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        opacity: showDots ? 1 : 0,
                        pointerEvents: showDots ? 'auto' : 'none',
                        transition: 'opacity 0.12s ease, background-color 0.12s ease',
                      }}
                    >
                      ⋮
                    </button>
                  </div>

                  {isMenuOpen && (
                    <div
                      role="menu"
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        position: 'absolute',
                        top: '38px',
                        right: '8px',
                        minWidth: '154px',
                        backgroundColor: '#1C1E22',
                        border: '1px solid #334155',
                        borderRadius: '10px',
                        padding: '5px',
                        boxShadow: '0 10px 28px rgba(0,0,0,0.65)',
                        zIndex: 80,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2px',
                      }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenRenameModal(thr);
                        }}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: 'transparent',
                          border: 'none',
                          borderRadius: '6px',
                          color: '#E2E8F0',
                          fontSize: '12.5px',
                          fontWeight: 500,
                          textAlign: 'left',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                        }}
                      >
                        <span>✏️</span>
                        <span>Renomear</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleTogglePinThread(thr);
                        }}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: 'transparent',
                          border: 'none',
                          borderRadius: '6px',
                          color: '#E2E8F0',
                          fontSize: '12.5px',
                          fontWeight: 500,
                          textAlign: 'left',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                        }}
                      >
                        <span>📌</span>
                        <span>{thr.pinned ? 'Desafixar' : 'Fixar'}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenMenuThreadId(null);
                          setDeletingThread(thr);
                        }}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: 'transparent',
                          border: 'none',
                          borderRadius: '6px',
                          color: '#FDA4AF',
                          fontSize: '12.5px',
                          fontWeight: 600,
                          textAlign: 'left',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                        }}
                      >
                        <span>🗑️</span>
                        <span>Excluir</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  const renderConversationPanel = () => (
    <div
      style={{
        flex: 1,
        height: '100%',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#0F1115',
        minWidth: 0,
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: isMobile ? '12px 14px' : '14px 20px',
          borderBottom: '1px solid #1E232B',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          backgroundColor: '#121417',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileShowList(true)}
              style={{
                padding: '6px 10px',
                borderRadius: '8px',
                backgroundColor: '#1C1E22',
                border: '1px solid #2C333D',
                color: '#E2E8F0',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              ☰ Conversas ({threads.length})
            </button>
          )}
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: '15px',
                fontWeight: 700,
                color: '#F8FAFC',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {activeThreadMeta?.title || 'Nova conversa com a Alya'}
            </div>
            <div style={{ fontSize: '11px', color: '#94A3B8', marginTop: '2px' }}>
              Memória sincronizada • {envLabel}
            </div>
          </div>
        </div>

        {isMobile && (
          <button
            type="button"
            onClick={handleNewThread}
            disabled={isSending}
            style={{
              padding: '6px 10px',
              borderRadius: '8px',
              backgroundColor: '#2C4863',
              border: '1px solid #4A7296',
              color: '#FFFFFF',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            + Nova
          </button>
        )}
      </div>

      {/* Messages Area */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          padding: isMobile ? '16px 14px' : '24px 28px',
          scrollPaddingTop: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
          WebkitOverflowScrolling: 'touch',
        }}
      >
        {isLoadingMessages ? (
          <div style={{ margin: 'auto', color: '#94A3B8', fontSize: '14px' }}>
            Carregando histórico da conversa...
          </div>
        ) : messages.length === 0 ? (
          <div
            style={{
              margin: 'auto',
              maxWidth: '460px',
              textAlign: 'center',
              color: '#94A3B8',
              padding: '24px',
            }}
          >
            <div style={{ fontSize: '36px', marginBottom: '12px' }}>✨</div>
            <h3 style={{ fontSize: '18px', fontWeight: 700, color: '#F8FAFC', margin: '0 0 8px' }}>
              Chat com a Alya & Especialistas
            </h3>
            <p style={{ fontSize: '13px', lineHeight: 1.6, margin: 0 }}>
              Continue qualquer conversa anterior na coluna ao lado ou escreva abaixo para começar um novo atendimento personalizado para sua profissão.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            const badgeText = msg.agentBadge || 'Alya';
            return (
              <div
                key={msg.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: isUser ? 'flex-end' : 'flex-start',
                  maxWidth: '820px',
                  width: '100%',
                  margin: '0 auto',
                }}
              >
                {!isUser && (
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      marginBottom: '5px',
                      padding: '3px 9px',
                      borderRadius: '999px',
                      backgroundColor: 'rgba(44, 72, 99, 0.28)',
                      border: '1px solid rgba(74, 114, 150, 0.45)',
                      fontSize: '11px',
                      fontWeight: 700,
                      color: '#93C5FD',
                    }}
                  >
                    <span>✨</span>
                    <span>{badgeText}</span>
                  </div>
                )}
                <div
                  style={{
                    maxWidth: isMobile ? '92%' : '78%',
                    padding: '12px 15px',
                    borderRadius: isUser ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
                    backgroundColor: isUser ? '#2C4863' : '#181B20',
                    border: isUser ? '1px solid #4A7296' : '1px solid #262C36',
                    color: '#F8FAFC',
                    fontSize: '14px',
                    lineHeight: 1.6,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {msg.text}
                </div>
                <span style={{ fontSize: '10px', color: '#64748B', marginTop: '4px' }}>
                  {formatMessageTime(msg.createdAt)}
                </span>
              </div>
            );
          })
        )}

        {isSending && (
          <div style={{ maxWidth: '820px', width: '100%', margin: '0 auto' }}>
            <div
              style={{
                display: 'inline-block',
                padding: '10px 14px',
                borderRadius: '12px',
                backgroundColor: '#181B20',
                border: '1px solid #262C36',
                color: '#94A3B8',
                fontSize: '13px',
              }}
            >
              Pensando na melhor resposta...
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Error banner */}
      {errorMsg && (
        <div
          style={{
            margin: '0 20px 8px',
            padding: '10px 14px',
            borderRadius: '8px',
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: '#FCA5A5',
            fontSize: '12px',
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSendMessage}
        style={{
          padding: isMobile ? '12px 14px' : '14px 24px 18px',
          borderTop: '1px solid #1E232B',
          backgroundColor: '#121417',
          flexShrink: 0,
        }}
      >
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={handleAttachmentSelect}
        />
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleAttachmentSelect}
        />
        <input
          ref={docInputRef}
          type="file"
          accept={DOC_ONLY_IMPORT_ACCEPT}
          style={{ display: 'none' }}
          onChange={handleAttachmentSelect}
        />

        {(pendingAttachment || attachError) && (
          <div style={{ maxWidth: '820px', margin: '0 auto 8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {attachError && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: '8px',
                  backgroundColor: 'rgba(225, 29, 72, 0.14)',
                  border: '1px solid #E11D48',
                  color: '#FDA4AF',
                  fontSize: '12px',
                }}
              >
                {attachError}
              </div>
            )}
            {pendingAttachment && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '10px',
                  width: 'fit-content',
                  maxWidth: '100%',
                  backgroundColor: '#1C1E22',
                  border: '1px solid #3D5A73',
                  borderRadius: '10px',
                  padding: '6px 12px',
                }}
              >
                {pendingAttachment.previewUrl ? (
                  <img
                    src={pendingAttachment.previewUrl}
                    alt={pendingAttachment.fileName}
                    style={{ width: '30px', height: '30px', borderRadius: '6px', objectFit: 'cover' }}
                  />
                ) : (
                  <span style={{ fontSize: '16px' }}>📄</span>
                )}
                <span
                  style={{
                    fontSize: '12.5px',
                    color: '#D9DEE4',
                    fontWeight: 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    maxWidth: 'min(260px, 55vw)',
                  }}
                >
                  {pendingAttachment.fileName}
                </span>
                <button
                  type="button"
                  aria-label="Remover anexo"
                  onClick={() => setPendingAttachment(null)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#8A96A3',
                    fontSize: '16px',
                    cursor: 'pointer',
                    padding: '2px 6px',
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </div>
            )}
          </div>
        )}

        <div
          style={{
            maxWidth: '820px',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'flex-end',
            gap: '10px',
            backgroundColor: '#181B20',
            border: '1px solid #2C333D',
            borderRadius: '12px',
            padding: '8px 10px',
          }}
        >
          <div ref={attachMenuRef} style={{ position: 'relative', flexShrink: 0 }}>
            <button
              type="button"
              disabled={isSending}
              onClick={() => setIsAttachMenuOpen((prev) => !prev)}
              title="Anexar foto ou documento"
              aria-label="Anexar foto ou documento"
              style={{
                width: '34px',
                height: '34px',
                borderRadius: '8px',
                backgroundColor: isAttachMenuOpen ? '#27323F' : '#121417',
                border: '1px solid #2C333D',
                color: '#D9DEE4',
                fontSize: '18px',
                fontWeight: 600,
                cursor: isSending ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              +
            </button>
            {isAttachMenuOpen && (
              <div
                style={{
                  position: 'absolute',
                  bottom: 'calc(100% + 10px)',
                  left: 0,
                  width: '268px',
                  maxWidth: 'calc(100vw - 48px)',
                  backgroundColor: '#1C1E22',
                  border: '1px solid #3D5A73',
                  borderRadius: '10px',
                  padding: '6px',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
                  zIndex: 120,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    backgroundColor: 'transparent',
                    border: 'none',
                    borderRadius: '6px',
                    color: '#D9DEE4',
                    fontSize: '13px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <span>📷</span>
                  <span>Câmera</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    backgroundColor: 'transparent',
                    border: 'none',
                    borderRadius: '6px',
                    color: '#D9DEE4',
                    fontSize: '13px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <span>🖼️</span>
                  <span>Galeria</span>
                </button>
                <button
                  type="button"
                  onClick={() => docInputRef.current?.click()}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    backgroundColor: 'transparent',
                    border: 'none',
                    borderRadius: '6px',
                    color: '#D9DEE4',
                    fontSize: '13px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <span>📄</span>
                  <span>Documentos</span>
                </button>
              </div>
            )}
          </div>

          <textarea
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSendMessage();
              }
            }}
            placeholder="Escreva sua mensagem para continuar esta conversa..."
            rows={1}
            maxLength={1500}
            disabled={isSending}
            style={{
              flex: 1,
              backgroundColor: 'transparent',
              border: 'none',
              outline: 'none',
              color: '#F8FAFC',
              fontSize: '14px',
              lineHeight: 1.5,
              resize: 'none',
              maxHeight: '140px',
              padding: '4px 6px',
              fontFamily: 'inherit',
            }}
          />
          <button
            type="submit"
            disabled={isSending || (!inputText.trim() && !pendingAttachment)}
            style={{
              padding: '8px 16px',
              borderRadius: '8px',
              backgroundColor: isSending || (!inputText.trim() && !pendingAttachment) ? '#1F2937' : '#2C4863',
              color: isSending || (!inputText.trim() && !pendingAttachment) ? '#64748B' : '#FFFFFF',
              border: isSending || (!inputText.trim() && !pendingAttachment) ? '1px solid #2C333D' : '1px solid #4A7296',
              fontSize: '13px',
              fontWeight: 700,
              cursor: isSending || (!inputText.trim() && !pendingAttachment) ? 'not-allowed' : 'pointer',
              flexShrink: 0,
            }}
          >
            {isSending ? 'Enviando...' : 'Enviar'}
          </button>
        </div>
      </form>
    </div>
  );

  return (
    <div
      style={{
        display: 'flex',
        flex: 1,
        width: '100%',
        height: '100%',
        minHeight: 0,
        minWidth: 0,
        backgroundColor: '#0F1115',
        overflow: 'hidden',
      }}
    >
      {isMobile ? (
        mobileShowList ? renderThreadsPanel() : renderConversationPanel()
      ) : (
        <>
          {renderThreadsPanel()}
          {renderConversationPanel()}
        </>
      )}

      {/* Modal: Renomear conversa */}
      {renamingThread && (
        <div
          onClick={() => {
            if (!isSavingRename) setRenamingThread(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.7)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 2500,
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Renomear conversa"
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: '#1C1E22',
              border: '1px solid #3D5A73',
              borderRadius: '14px',
              padding: '22px',
              maxWidth: '420px',
              width: '100%',
              boxShadow: '0 12px 36px rgba(0,0,0,0.65)',
            }}
          >
            <h3 style={{ margin: '0 0 12px 0', fontSize: '17px', fontWeight: 600, color: '#F8FAFC' }}>
              Renomear conversa
            </h3>
            <form onSubmit={handleConfirmRename}>
              <input
                type="text"
                autoFocus
                required
                maxLength={80}
                value={renameInput}
                disabled={isSavingRename}
                onChange={(e) => setRenameInput(e.target.value)}
                placeholder="Digite o novo título..."
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: '1px solid #334155',
                  backgroundColor: '#121417',
                  color: '#F8FAFC',
                  fontSize: '14px',
                  outline: 'none',
                  boxSizing: 'border-box',
                  marginBottom: '16px',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button
                  type="button"
                  disabled={isSavingRename}
                  onClick={() => setRenamingThread(null)}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '8px',
                    border: '1px solid #334155',
                    backgroundColor: 'transparent',
                    color: '#94A3B8',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingRename || !renameInput.trim()}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: '#2563EB',
                    color: '#FFFFFF',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: isSavingRename || !renameInput.trim() ? 'not-allowed' : 'pointer',
                    opacity: isSavingRename || !renameInput.trim() ? 0.6 : 1,
                  }}
                >
                  {isSavingRename ? 'Salvando...' : 'Salvar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Excluir conversa */}
      {deletingThread && (
        <div
          onClick={() => {
            if (!isDeletingThread) setDeletingThread(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.7)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 2500,
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Excluir conversa"
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: '#1C1E22',
              border: '1px solid #E11D48',
              borderRadius: '14px',
              padding: '22px',
              maxWidth: '420px',
              width: '100%',
              boxShadow: '0 12px 36px rgba(0,0,0,0.65)',
            }}
          >
            <h3 style={{ margin: '0 0 10px 0', fontSize: '17px', fontWeight: 600, color: '#F8FAFC' }}>
              Excluir conversa?
            </h3>
            <p style={{ margin: '0 0 18px 0', fontSize: '13.5px', color: '#94A3B8', lineHeight: 1.5 }}>
              A conversa <strong style={{ color: '#F8FAFC' }}>{deletingThread.title || 'Conversa'}</strong> e todo o histórico de mensagens dela serão removidos permanentemente.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                disabled={isDeletingThread}
                onClick={() => setDeletingThread(null)}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: '1px solid #334155',
                  backgroundColor: 'transparent',
                  color: '#94A3B8',
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingThread}
                onClick={() => void handleConfirmDeleteThread()}
                style={{
                  padding: '8px 16px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#E11D48',
                  color: '#FFFFFF',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: isDeletingThread ? 'wait' : 'pointer',
                }}
              >
                {isDeletingThread ? 'Excluindo...' : 'Excluir'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
