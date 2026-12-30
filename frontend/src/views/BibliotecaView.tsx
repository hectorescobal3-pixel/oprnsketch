import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { AppStorage } from '../services/app-storage';
import { sanitizePlainText } from '../security/sanitizer';
import { AiConversationalService } from '../services/ai-conversational-service';
import { SubscriptionPlan, getApiBaseUrl } from '../services/user-plan-service';
import { fetchWithAuthRetry } from '../services/firebase-client';
import { useToast } from '../hooks/useToast';
import {
  DOCUMENT_IMPORT_ACCEPT,
  prepareDocumentOrImageForUpload,
} from '../security/document-upload-validator';
import { getDynamicPlaybooksForProfile, PlaybookItem } from '../config/playbooksConfig';
import { sanitizeCustomProfessionText } from '../config/professionsConfig';

export type ArchiveCategory = 'contrato' | 'documento' | 'imagem';

export interface LibraryArchiveDoc {
  id: string;
  scope: 'individual' | 'empresa';
  category: ArchiveCategory;
  title: string;
  fileName: string;
  clientName: string;
  clientDocument: string;
  docDate: string;
  year: string;
  startDate: string;
  endDate: string;
  financialTerms: string;
  keyClauses: string;
  notes: string;
  rawSummary: string;
  aiEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

type ArchiveDraft = Omit<LibraryArchiveDoc, 'id' | 'scope' | 'createdAt' | 'updatedAt'>;

const EMPTY_DRAFT: ArchiveDraft = {
  category: 'documento',
  title: '',
  fileName: '',
  clientName: '',
  clientDocument: '',
  docDate: '',
  year: String(new Date().getFullYear()),
  startDate: '',
  endDate: '',
  financialTerms: '',
  keyClauses: '',
  notes: '',
  rawSummary: '',
  aiEnabled: true,
};

interface BibliotecaViewProps {
  context: WorkspaceContext;
  userPlan?: SubscriptionPlan;
  isOwner?: boolean;
  onRequestUpgrade?: (requiredPlan: 'essential_monthly' | 'pro_lifetime', featureName: string) => void;
}

export const BibliotecaView: React.FC<BibliotecaViewProps> = ({
  context,
  userPlan = 'free',
  isOwner = false,
  onRequestUpgrade,
}) => {
  const isFreeReadOnly = !isOwner && userPlan === 'free';
  const scopeKey: 'individual' | 'empresa' = context.type === 'CORPORATE' ? 'empresa' : 'individual';

  const [documents, setDocuments] = useState<LibraryArchiveDoc[]>([]);
  const [isLoadingDocs, setIsLoadingDocs] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'ALL' | ArchiveCategory>('ALL');
  const [isExtracting, setIsExtracting] = useState(false);
  const [isSavingDoc, setIsSavingDoc] = useState(false);
  const [hoveredDocId, setHoveredDocId] = useState<string | null>(null);

  // Modal de revisão / visualização / edição
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ArchiveDraft>(EMPTY_DRAFT);
  const [deletingDoc, setDeletingDoc] = useState<LibraryArchiveDoc | null>(null);

  // Toast Notification State
  const { toastMessage, showToast } = useToast(3500);

  // Playbooks Comerciais & IA State
  const [playbookTopic, setPlaybookTopic] = useState('');
  const [customPlaybookCards, setCustomPlaybookCards] = useState<PlaybookItem[] | null>(null);
  const [activeScenarioLabel, setActiveScenarioLabel] = useState<string | null>(null);
  const [playbookError, setPlaybookError] = useState<string | null>(null);
  const [isGeneratingPlaybook, setIsGeneratingPlaybook] = useState(false);
  const [profileTick, setProfileTick] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeProfile = useMemo(() => {
    void profileTick;
    return AppStorage.getProfile(context.type);
  }, [context.type, profileTick]);

  const dynamicPlaybooks = useMemo(
    () => getDynamicPlaybooksForProfile(activeProfile.profession, activeProfile.segment),
    [activeProfile.profession, activeProfile.segment]
  );

  const displayedPlaybooks = customPlaybookCards || dynamicPlaybooks.playbooks;

  const fetchLibraryDocs = useCallback(async () => {
    setIsLoadingDocs(true);
    try {
      const res = await fetchWithAuthRetry(
        `${getApiBaseUrl()}/api/library/docs?scope=${encodeURIComponent(scopeKey)}`,
        {
          method: 'GET',
          headers: {
            'X-Workspace-Context': context.type === 'CORPORATE' ? 'corporate' : 'personal',
          },
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { docs?: LibraryArchiveDoc[] };
        setDocuments(Array.isArray(data.docs) ? data.docs : []);
      }
    } catch {
      // mantém estado atual em caso de falha transitória
    } finally {
      setIsLoadingDocs(false);
    }
  }, [scopeKey, context.type]);

  useEffect(() => {
    setDocuments([]);
    setCustomPlaybookCards(null);
    setActiveScenarioLabel(null);
    setPlaybookError(null);
    setProfileTick((t) => t + 1);
    void fetchLibraryDocs();

    const onCloudSynced = () => {
      setProfileTick((t) => t + 1);
      void fetchLibraryDocs();
    };
    const onProfileUpdated = () => {
      setCustomPlaybookCards(null);
      setActiveScenarioLabel(null);
      setPlaybookError(null);
      setProfileTick((t) => t + 1);
    };
    window.addEventListener('opensketch:cloud-synced', onCloudSynced);
    window.addEventListener('opensketch:profile-updated', onProfileUpdated);
    return () => {
      window.removeEventListener('opensketch:cloud-synced', onCloudSynced);
      window.removeEventListener('opensketch:profile-updated', onProfileUpdated);
    };
  }, [context.type, fetchLibraryDocs]);

  useEffect(() => {
    if (!isReviewModalOpen && !deletingDoc) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSavingDoc) {
        if (deletingDoc) setDeletingDoc(null);
        else if (isReviewModalOpen) setIsReviewModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isReviewModalOpen, deletingDoc, isSavingDoc]);

  const handleGeneratePlaybook = async () => {
    const topic = sanitizePlainText(playbookTopic).trim().slice(0, 500);
    if (!topic) return;
    setIsGeneratingPlaybook(true);
    setPlaybookError(null);
    try {
      const cleanProf = sanitizeCustomProfessionText(activeProfile.profession, 100);
      const cleanArea = sanitizeCustomProfessionText(activeProfile.segment, 120);
      const result = await AiConversationalService.generateCustomPlaybookScript({
        topic,
        scope: context.type,
        profession: cleanProf,
        segment: cleanArea,
      });
      if (!result.ok) {
        setPlaybookError(result.error);
        return;
      }
      setCustomPlaybookCards(result.cards);
      setActiveScenarioLabel(topic.length > 48 ? `${topic.slice(0, 48)}...` : topic);
      showToast('✓ 3 scripts atualizados nos cards acima!');
      AppStorage.recordProgressEvent(context.type, {
        module: 'biblioteca',
        actionType: 'playbook_ai_generated',
        contextTag: 'prospectar',
        summary: 'Novo script comercial personalizado gerado com IA',
      });
    } finally {
      setIsGeneratingPlaybook(false);
    }
  };

  const getCategoryLabel = (cat: ArchiveCategory): string => {
    switch (cat) {
      case 'contrato':
        return 'Contrato';
      case 'imagem':
        return 'Imagem';
      default:
        return 'Documento';
    }
  };

  const getCategoryIcon = (cat: ArchiveCategory): string => {
    switch (cat) {
      case 'contrato':
        return '📑';
      case 'imagem':
        return '🖼️';
      default:
        return '📄';
    }
  };

  const formatDateBr = (iso?: string): string => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return iso;
    return d.toLocaleDateString('pt-BR');
  };

  // ================= EXTRAÇÃO EM MEMÓRIA VIA /api/library/extract =================
  const handleFileSelectForExtract = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsExtracting(true);
    try {
      const prepared = await prepareDocumentOrImageForUpload(file);
      if (!prepared.ok) {
        showToast(`⚠️ ${prepared.reason}`);
        return;
      }

      const res = await fetchWithAuthRetry(`${getApiBaseUrl()}/api/library/extract`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Workspace-Context': context.type === 'CORPORATE' ? 'corporate' : 'personal',
        },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: prepared.mimeType,
          base64Data: prepared.base64Data,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        extracted?: Partial<ArchiveDraft>;
        message?: string;
        source?: string;
      };

      if (!res.ok || !data.extracted) {
        showToast(`⚠️ ${data.message || 'Não foi possível extrair o documento. Tente novamente.'}`);
        return;
      }

      setEditingDocId(null);
      setDraft({
        category:
          data.extracted.category === 'contrato' || data.extracted.category === 'imagem'
            ? data.extracted.category
            : 'documento',
        title: data.extracted.title || file.name.replace(/\.[^.]+$/, ''),
        fileName: data.extracted.fileName || file.name,
        clientName: data.extracted.clientName || '',
        clientDocument: data.extracted.clientDocument || '',
        docDate: data.extracted.docDate || '',
        year: data.extracted.year || String(new Date().getFullYear()),
        startDate: data.extracted.startDate || '',
        endDate: data.extracted.endDate || '',
        financialTerms: data.extracted.financialTerms || '',
        keyClauses: data.extracted.keyClauses || '',
        notes: data.extracted.notes || '',
        rawSummary: data.extracted.rawSummary || '',
        aiEnabled: true,
      });
      setIsReviewModalOpen(true);
      showToast(
        data.source === 'gemini'
          ? '✓ Texto estruturado extraído! Revise os dados antes de salvar.'
          : '✓ Arquivo lido! Revise e complete os campos antes de salvar.'
      );
    } catch {
      showToast('⚠️ Falha de conexão ao extrair o arquivo.');
    } finally {
      setIsExtracting(false);
    }
  };

  const handleOpenEditDoc = (doc: LibraryArchiveDoc, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setEditingDocId(doc.id);
    setDraft({
      category: doc.category,
      title: doc.title,
      fileName: doc.fileName,
      clientName: doc.clientName,
      clientDocument: doc.clientDocument,
      docDate: doc.docDate,
      year: doc.year,
      startDate: doc.startDate,
      endDate: doc.endDate,
      financialTerms: doc.financialTerms,
      keyClauses: doc.keyClauses,
      notes: doc.notes,
      rawSummary: doc.rawSummary,
      aiEnabled: doc.aiEnabled,
    });
    setIsReviewModalOpen(true);
  };

  const handleSaveArchiveDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim() || isSavingDoc) return;

    setIsSavingDoc(true);
    try {
      const url = editingDocId
        ? `${getApiBaseUrl()}/api/library/docs/${encodeURIComponent(editingDocId)}`
        : `${getApiBaseUrl()}/api/library/docs`;
      const method = editingDocId ? 'PATCH' : 'POST';

      const res = await fetchWithAuthRetry(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Workspace-Context': context.type === 'CORPORATE' ? 'corporate' : 'personal',
        },
        body: JSON.stringify({
          ...draft,
          scope: scopeKey,
          title: draft.title.trim(),
        }),
      });

      const data = (await res.json().catch(() => ({}))) as { doc?: LibraryArchiveDoc; message?: string };
      if (!res.ok || !data.doc) {
        showToast(`⚠️ ${data.message || 'Erro ao salvar documento na Biblioteca.'}`);
        return;
      }

      if (editingDocId) {
        setDocuments((prev) => prev.map((d) => (d.id === data.doc!.id ? data.doc! : d)));
        showToast('✓ Registro atualizado na Biblioteca!');
      } else {
        setDocuments((prev) => [data.doc!, ...prev]);
        showToast('✓ Documento salvo no acervo em texto!');
        AppStorage.recordProgressEvent(context.type, {
          module: 'biblioteca',
          actionType: 'library_text_doc_created',
          contextTag: 'atualizado',
          summary: `Documento adicionado ao acervo: ${data.doc.title.slice(0, 60)}`,
        });
      }
      setIsReviewModalOpen(false);
      setEditingDocId(null);
    } catch {
      showToast('⚠️ Erro de conexão ao salvar o documento.');
    } finally {
      setIsSavingDoc(false);
    }
  };

  const handleToggleAiEnabled = async (doc: LibraryArchiveDoc, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextVal = !doc.aiEnabled;
    setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...d, aiEnabled: nextVal } : d)));
    try {
      const res = await fetchWithAuthRetry(
        `${getApiBaseUrl()}/api/library/docs/${encodeURIComponent(doc.id)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Workspace-Context': context.type === 'CORPORATE' ? 'corporate' : 'personal',
          },
          body: JSON.stringify({ scope: scopeKey, aiEnabled: nextVal }),
        }
      );
      if (!res.ok) {
        setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...d, aiEnabled: doc.aiEnabled } : d)));
        showToast('⚠️ Não foi possível atualizar a permissão da IA.');
        return;
      }
      showToast(`Consulta da Alya para "${doc.title}": ${nextVal ? 'Habilitada' : 'Desabilitada'}.`);
    } catch {
      setDocuments((prev) => prev.map((d) => (d.id === doc.id ? { ...d, aiEnabled: doc.aiEnabled } : d)));
      showToast('⚠️ Falha de conexão ao atualizar Consulta IA.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingDoc) return;
    const target = deletingDoc;
    setDeletingDoc(null);
    try {
      const res = await fetchWithAuthRetry(
        `${getApiBaseUrl()}/api/library/docs/${encodeURIComponent(target.id)}?scope=${encodeURIComponent(scopeKey)}`,
        {
          method: 'DELETE',
          headers: {
            'X-Workspace-Context': context.type === 'CORPORATE' ? 'corporate' : 'personal',
          },
        }
      );
      if (!res.ok) {
        showToast('⚠️ Não foi possível excluir este documento.');
        return;
      }
      setDocuments((prev) => prev.filter((d) => d.id !== target.id));
      showToast(`"${target.title}" removido da Biblioteca.`);
    } catch {
      showToast('⚠️ Falha de conexão ao excluir.');
    }
  };

  // ================= FILTROS E PESQUISA =================
  const filteredDocs = documents.filter((doc) => {
    const matchesCategory = selectedCategory === 'ALL' || doc.category === selectedCategory;
    const term = searchTerm.toLowerCase().trim();
    if (!term) return matchesCategory;

    const hay = [
      doc.id,
      doc.title,
      doc.fileName,
      doc.clientName,
      doc.clientDocument,
      doc.year,
      doc.docDate,
      doc.financialTerms,
      doc.keyClauses,
      doc.notes,
      doc.rawSummary,
      getCategoryLabel(doc.category),
    ]
      .join(' ')
      .toLowerCase();

    return matchesCategory && hay.includes(term);
  });

  const countAll = documents.length;
  const countContratos = documents.filter((d) => d.category === 'contrato').length;
  const countDocumentos = documents.filter((d) => d.category === 'documento').length;
  const countImagens = documents.filter((d) => d.category === 'imagem').length;

  return (
    <div className="responsive-view-container" style={{ flex: 1, overflowY: 'auto', boxSizing: 'border-box' }}>
      {/* Toast Feedback */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="responsive-toast"
          style={{
            position: 'fixed',
            bottom: '28px',
            right: '28px',
            backgroundColor: '#1C1E22',
            border: '1px solid #10B981',
            borderRadius: '10px',
            padding: '14px 20px',
            color: '#D9DEE4',
            fontSize: '14px',
            boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span style={{ color: '#10B981', fontSize: '18px' }}>✓</span>
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '16px',
          marginBottom: '22px',
          borderBottom: '1px solid #1C1E22',
          paddingBottom: '18px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
            <h1 style={{ margin: 0, fontSize: '22px', fontWeight: 600, color: '#D9DEE4' }}>
              Biblioteca
            </h1>
            <span
              style={{
                fontSize: '11px',
                fontWeight: 600,
                color: context.type === 'CORPORATE' ? '#93C5FD' : '#8A96A3',
                backgroundColor: '#1C1E22',
                border: '1px solid #272C34',
                padding: '2px 8px',
                borderRadius: '4px',
              }}
            >
              {context.type === 'CORPORATE' ? 'Minha Empresa' : 'Meu Trabalho'}
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '14px', color: '#8A96A3' }}>
            Acervo em texto estruturado para consulta rápida e pela IA (sem armazenar arquivos pesados). Contratos ficam em <strong style={{ color: '#CBD5E1' }}>Contratos</strong>; planilhas, PDFs gerais e textos ficam em <strong style={{ color: '#CBD5E1' }}>Documentos</strong>.
          </p>
        </div>

        {/* Botão Principal: Adicionar arquivos */}
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept={DOCUMENT_IMPORT_ACCEPT}
            style={{ display: 'none' }}
            disabled={isExtracting}
            onChange={handleFileSelectForExtract}
          />
          <button
            type="button"
            onClick={() => {
              if (isFreeReadOnly) {
                onRequestUpgrade?.('essential_monthly', 'Adicionar Arquivos na Biblioteca');
                return;
              }
              fileInputRef.current?.click();
            }}
            disabled={isExtracting}
            style={{
              padding: '12px 22px',
              backgroundColor: '#2563EB',
              color: '#FFFFFF',
              borderRadius: '8px',
              border: 'none',
              fontSize: '14px',
              fontWeight: 600,
              cursor: isExtracting ? 'wait' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              boxShadow: '0 0 16px rgba(37,99,235,0.35)',
              transition: 'all 0.2s ease',
            }}
          >
            <span style={{ fontSize: '16px' }}>{isExtracting ? '⏳' : '+'}</span>
            <span>{isExtracting ? 'Extraindo texto...' : 'Adicionar arquivos'}</span>
          </button>
        </div>
      </div>

      {/* Category Filter Chips: Todos, Contratos, Documentos, Imagens */}
      <div style={{ display: 'flex', gap: '10px', marginBottom: '20px', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => setSelectedCategory('ALL')}
          style={{
            padding: '8px 16px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: selectedCategory === 'ALL' ? 600 : 400,
            backgroundColor: selectedCategory === 'ALL' ? '#3D5A73' : '#1C1E22',
            color: selectedCategory === 'ALL' ? '#FFFFFF' : '#8A96A3',
            border: selectedCategory === 'ALL' ? '1px solid #4A6D8C' : '1px solid #272C34',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <span>📁 Todos</span>
          <span style={{ fontSize: '11px', opacity: 0.85, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countAll}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedCategory('contrato')}
          style={{
            padding: '8px 16px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: selectedCategory === 'contrato' ? 600 : 400,
            backgroundColor: selectedCategory === 'contrato' ? '#D97706' : '#1C1E22',
            color: selectedCategory === 'contrato' ? '#FFFFFF' : '#8A96A3',
            border: selectedCategory === 'contrato' ? '1px solid #B45309' : '1px solid #272C34',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <span>📑 Contratos</span>
          <span style={{ fontSize: '11px', opacity: 0.85, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countContratos}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedCategory('documento')}
          style={{
            padding: '8px 16px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: selectedCategory === 'documento' ? 600 : 400,
            backgroundColor: selectedCategory === 'documento' ? '#2563EB' : '#1C1E22',
            color: selectedCategory === 'documento' ? '#FFFFFF' : '#8A96A3',
            border: selectedCategory === 'documento' ? '1px solid #1D4ED8' : '1px solid #272C34',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <span>📄 Documentos</span>
          <span style={{ fontSize: '11px', opacity: 0.85, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countDocumentos}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedCategory('imagem')}
          style={{
            padding: '8px 16px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: selectedCategory === 'imagem' ? 600 : 400,
            backgroundColor: selectedCategory === 'imagem' ? '#10B981' : '#1C1E22',
            color: selectedCategory === 'imagem' ? '#FFFFFF' : '#8A96A3',
            border: selectedCategory === 'imagem' ? '1px solid #059669' : '1px solid #272C34',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <span>🖼️ Imagens</span>
          <span style={{ fontSize: '11px', opacity: 0.85, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countImagens}
          </span>
        </button>
      </div>

      {/* Search Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          backgroundColor: '#1C1E22',
          border: '1px solid #272C34',
          borderRadius: '10px',
          padding: '12px 18px',
          marginBottom: '20px',
        }}
      >
        <span style={{ color: '#8A96A3', fontSize: '16px' }}>🔍</span>
        <input
          type="text"
          placeholder="Pesquisar por título, cliente, ano, cláusula ou valor..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          style={{
            flex: '1 1 160px',
            minWidth: 0,
            backgroundColor: 'transparent',
            border: 'none',
            color: '#D9DEE4',
            fontSize: '14px',
            outline: 'none',
          }}
        />
        {searchTerm && (
          <button
            type="button"
            onClick={() => setSearchTerm('')}
            style={{
              background: 'none',
              border: 'none',
              color: '#8A96A3',
              cursor: 'pointer',
              fontSize: '14px',
            }}
          >
            ✕ Limpar
          </button>
        )}
        <span style={{ fontSize: '13px', color: '#8A96A3' }}>
          {filteredDocs.length} de {documents.length} registro(s)
        </span>
      </div>

      {/* Documents Table */}
      <div
        className="table-responsive-wrapper"
        style={{
          backgroundColor: '#1C1E22',
          border: '1px solid #272C34',
          borderRadius: '12px',
          overflowX: 'auto',
        }}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #272C34', backgroundColor: '#16191E', color: '#8A96A3' }}>
              <th style={{ padding: '14px 18px', width: '105px' }}>ID</th>
              <th style={{ padding: '14px 18px' }}>Título / Documento</th>
              <th style={{ padding: '14px 18px', width: '130px' }}>Categoria</th>
              <th style={{ padding: '14px 18px', width: '190px' }}>Cliente / Ano</th>
              <th style={{ padding: '14px 18px', width: '130px' }}>Data de Inclusão</th>
              <th style={{ padding: '14px 18px', width: '130px' }}>Consulta IA</th>
              <th style={{ padding: '14px 18px', textAlign: 'right', width: '190px' }}>Ações</th>
            </tr>
          </thead>
          <tbody>
            {isLoadingDocs && documents.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: '36px', textAlign: 'center', color: '#8A96A3' }}>
                  Carregando acervo...
                </td>
              </tr>
            ) : filteredDocs.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: '44px', textAlign: 'center', color: '#8A96A3' }}>
                  <div style={{ fontSize: '30px', marginBottom: '8px' }}>📂</div>
                  <div style={{ fontSize: '15px', fontWeight: 500, color: '#D9DEE4' }}>
                    Nenhum registro encontrado
                  </div>
                  <div style={{ fontSize: '13px', marginTop: '4px' }}>
                    Clique em &quot;+ Adicionar arquivos&quot; para extrair contratos, PDFs, planilhas ou imagens em texto estruturado.
                  </div>
                </td>
              </tr>
            ) : (
              filteredDocs.map((doc) => {
                const isHovered = hoveredDocId === doc.id;
                const clientYearLabel = [doc.clientName, doc.year].filter(Boolean).join(' • ') || '—';
                return (
                  <tr
                    key={doc.id}
                    onClick={() => handleOpenEditDoc(doc)}
                    onMouseEnter={() => setHoveredDocId(doc.id)}
                    onMouseLeave={() => setHoveredDocId(null)}
                    style={{
                      borderBottom: '1px solid #22262C',
                      backgroundColor: isHovered ? '#1F242C' : 'transparent',
                      cursor: 'pointer',
                      transition: 'background-color 0.15s ease',
                    }}
                  >
                    <td style={{ padding: '14px 18px', color: '#8A96A3', fontFamily: 'monospace', fontSize: '12px' }}>
                      {doc.id}
                    </td>

                    <td style={{ padding: '14px 18px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span style={{ fontSize: '18px' }}>{getCategoryIcon(doc.category)}</span>
                        <div>
                          <div style={{ fontWeight: 600, color: isHovered ? '#FFFFFF' : '#D9DEE4' }}>
                            {doc.title}
                          </div>
                          {(doc.financialTerms || doc.rawSummary) && (
                            <div
                              style={{
                                fontSize: '11.5px',
                                color: '#8A96A3',
                                maxWidth: '360px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {doc.financialTerms || doc.rawSummary}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td style={{ padding: '14px 18px' }}>
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: 600,
                          padding: '3px 8px',
                          borderRadius: '4px',
                          backgroundColor:
                            doc.category === 'contrato'
                              ? 'rgba(245, 158, 11, 0.15)'
                              : doc.category === 'imagem'
                              ? 'rgba(16, 185, 129, 0.15)'
                              : 'rgba(59, 130, 246, 0.16)',
                          color:
                            doc.category === 'contrato'
                              ? '#FCD34D'
                              : doc.category === 'imagem'
                              ? '#6EE7B7'
                              : '#93C5FD',
                          border: `1px solid ${
                            doc.category === 'contrato'
                              ? 'rgba(245, 158, 11, 0.35)'
                              : doc.category === 'imagem'
                              ? 'rgba(16, 185, 129, 0.35)'
                              : 'rgba(59, 130, 246, 0.35)'
                          }`,
                        }}
                      >
                        {getCategoryLabel(doc.category)}
                      </span>
                    </td>

                    <td style={{ padding: '14px 18px', color: '#CBD5E1', fontSize: '12.5px' }}>
                      {clientYearLabel}
                    </td>

                    <td style={{ padding: '14px 18px', color: '#8A96A3', fontSize: '12px' }}>
                      {formatDateBr(doc.createdAt)}
                    </td>

                    <td style={{ padding: '14px 18px' }}>
                      <button
                        type="button"
                        onClick={(e) => handleToggleAiEnabled(doc, e)}
                        title="Clique para ligar ou desligar o acesso da Alya a este documento"
                        style={{
                          border: 'none',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '4px 8px',
                          borderRadius: '5px',
                          backgroundColor: doc.aiEnabled ? '#064E3B' : '#1E293B',
                          color: doc.aiEnabled ? '#6EE7B7' : '#94A3B8',
                          fontSize: '11.5px',
                          fontWeight: 600,
                        }}
                      >
                        <span>🤖</span>
                        <span>{doc.aiEnabled ? 'Autorizado' : 'Restrito'}</span>
                      </button>
                    </td>

                    <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          onClick={(e) => handleOpenEditDoc(doc, e)}
                          title="Visualizar ou editar texto extraído"
                          style={{
                            padding: '6px 10px',
                            backgroundColor: '#2563EB',
                            border: 'none',
                            borderRadius: '6px',
                            color: '#FFFFFF',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          👁️ Visualizar / Editar
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeletingDoc(doc);
                          }}
                          title="Excluir registro da biblioteca"
                          aria-label={`Excluir ${doc.title}`}
                          style={{
                            padding: '6px 8px',
                            backgroundColor: '#1E1417',
                            border: '1px solid #E11D48',
                            borderRadius: '6px',
                            color: '#FDA4AF',
                            fontSize: '12px',
                            cursor: 'pointer',
                          }}
                        >
                          🗑️
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* ================= PLAYBOOKS COMERCIAIS & SCRIPTS IA ================= */}
      <div
        style={{
          marginTop: '24px',
          backgroundColor: '#1C1E22',
          border: '1px solid #272C34',
          borderRadius: '12px',
          padding: '22px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
          <div>
            <h2 style={{ margin: '0 0 4px 0', fontSize: '18px', fontWeight: 700, color: '#F8FAFC' }}>
              📖 Playbooks Comerciais & Scripts Prontos (IA)
            </h2>
            <p style={{ margin: 0, fontSize: '13px', color: '#8A96A3' }}>
              Copie roteiros adaptados ao seu segmento ou peça à Lana • Vendas um novo script personalizado.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: '11.5px',
                fontWeight: 600,
                color: activeScenarioLabel ? '#6EE7B7' : '#93C5FD',
                backgroundColor: '#121417',
                border: `1px solid ${activeScenarioLabel ? '#059669' : '#2C4863'}`,
                borderRadius: '999px',
                padding: '4px 10px',
              }}
            >
              {activeScenarioLabel
                ? `Cenário ativo: ${activeScenarioLabel}`
                : `Adaptado para: ${dynamicPlaybooks.profileDisplay}`}
            </span>
            {customPlaybookCards && (
              <button
                type="button"
                onClick={() => {
                  setCustomPlaybookCards(null);
                  setActiveScenarioLabel(null);
                  setPlaybookError(null);
                }}
                style={{
                  background: 'none',
                  border: '1px solid #334155',
                  borderRadius: '999px',
                  color: '#94A3B8',
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '4px 10px',
                  cursor: 'pointer',
                }}
              >
                Voltar ao padrão
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 250px), 1fr))', gap: '12px', marginBottom: '18px' }}>
          {displayedPlaybooks.map((pb) => (
            <div
              key={pb.id}
              style={{
                backgroundColor: '#121417',
                border: '1px solid #272C34',
                borderRadius: '10px',
                padding: '14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <div style={{ fontSize: '11px', fontWeight: 700, color: '#4A7296' }}>{pb.agent}</div>
              <div style={{ fontSize: '14px', fontWeight: 700, color: '#F8FAFC' }}>{pb.title}</div>
              <p style={{ margin: 0, fontSize: '12px', color: '#CBD5E1', lineHeight: 1.5, flex: 1 }}>{pb.text}</p>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard?.writeText(pb.text);
                    AppStorage.recordProgressEvent(context.type, {
                      module: 'biblioteca',
                      actionType: `playbook_copy_${pb.id}`,
                      contextTag: 'prospectar',
                      summary: 'Playbook comercial copiado para aplicação',
                      throttleMs: 300000,
                    });
                    showToast('✓ Script copiado para a área de transferência!');
                  } catch {
                    showToast('Não foi possível copiar automaticamente. Selecione o texto manualmente.');
                  }
                }}
                style={{
                  alignSelf: 'flex-start',
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: '1px solid #3B5B78',
                  backgroundColor: '#1E293B',
                  color: '#F8FAFC',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Copiar Script
              </button>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <input
            type="text"
            maxLength={500}
            value={playbookTopic}
            onChange={(e) => setPlaybookTopic(e.target.value)}
            placeholder={dynamicPlaybooks.placeholder}
            style={{
              flex: '1 1 220px',
              minWidth: 0,
              padding: '10px 12px',
              borderRadius: '8px',
              border: '1px solid #272C34',
              backgroundColor: '#121417',
              color: '#F8FAFC',
              fontSize: '13px',
              outline: 'none',
            }}
          />
          <button
            type="button"
            disabled={isGeneratingPlaybook || !playbookTopic.trim()}
            onClick={handleGeneratePlaybook}
            style={{
              padding: '10px 18px',
              borderRadius: '8px',
              border: '1px solid #4A7296',
              backgroundColor: '#2C4863',
              color: '#FFFFFF',
              fontSize: '13px',
              fontWeight: 700,
              cursor: isGeneratingPlaybook || !playbookTopic.trim() ? 'not-allowed' : 'pointer',
            }}
          >
            {isGeneratingPlaybook ? 'Gerando...' : 'Gerar Playbook com IA'}
          </button>
        </div>

        {playbookError && (
          <div
            role="alert"
            style={{
              marginTop: '14px',
              backgroundColor: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              borderRadius: '10px',
              padding: '12px 14px',
              fontSize: '13px',
              color: '#FCA5A5',
              lineHeight: 1.5,
            }}
          >
            ⚠️ {playbookError}
          </div>
        )}
      </div>

      {/* ================= MODAL DE REVISÃO / EDIÇÃO DO ACERVO EM TEXTO ================= */}
      {isReviewModalOpen && (
        <div
          style={modalBackdropStyle}
          onClick={() => {
            if (!isSavingDoc) setIsReviewModalOpen(false);
          }}
        >
          <div
            className="responsive-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-review-title"
            style={{ ...modalBoxStyle, maxWidth: '720px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h2 id="archive-review-title" style={{ margin: 0, fontSize: '19px', fontWeight: 600, color: '#F8FAFC' }}>
                {editingDocId ? 'Visualizar / Editar Documento' : 'Revisar Texto Extraído'}
              </h2>
              <button
                type="button"
                aria-label="Fechar modal"
                disabled={isSavingDoc}
                onClick={() => setIsReviewModalOpen(false)}
                style={{ background: 'none', border: 'none', color: '#8A96A3', fontSize: '20px', cursor: 'pointer', padding: '4px 8px' }}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                marginBottom: '16px',
                padding: '9px 12px',
                borderRadius: '8px',
                backgroundColor: 'rgba(59, 130, 246, 0.1)',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                color: '#CBD5E1',
                fontSize: '12px',
                lineHeight: 1.45,
              }}
            >
              ℹ️ Apenas o texto estruturado fica salvo aqui para consulta rápida e pela Alya. Mantenha o arquivo original assinado guardado com segurança fora da plataforma.
            </div>

            <form onSubmit={handleSaveArchiveDoc} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: '12px' }}>
                <div>
                  <label style={modalLabelStyle}>Título *</label>
                  <input
                    type="text"
                    required
                    maxLength={180}
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    placeholder="Ex: Contrato de Locação Comercial"
                    style={modalInputStyle}
                  />
                </div>
                <div>
                  <label style={modalLabelStyle}>Categoria</label>
                  <select
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value as ArchiveCategory })}
                    style={modalInputStyle}
                  >
                    <option value="contrato">📑 Contrato</option>
                    <option value="documento">📄 Documento</option>
                    <option value="imagem">🖼️ Imagem</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '12px' }}>
                <div>
                  <label style={modalLabelStyle}>Cliente / Parte</label>
                  <input
                    type="text"
                    maxLength={140}
                    value={draft.clientName}
                    onChange={(e) => setDraft({ ...draft, clientName: e.target.value })}
                    placeholder="Nome ou razão social"
                    style={modalInputStyle}
                  />
                </div>
                <div>
                  <label style={modalLabelStyle}>CPF / CNPJ</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={draft.clientDocument}
                    onChange={(e) => setDraft({ ...draft, clientDocument: e.target.value })}
                    placeholder="000.000.000-00"
                    style={modalInputStyle}
                  />
                </div>
                <div>
                  <label style={modalLabelStyle}>Ano</label>
                  <input
                    type="text"
                    maxLength={10}
                    value={draft.year}
                    onChange={(e) => setDraft({ ...draft, year: e.target.value })}
                    placeholder="2026"
                    style={modalInputStyle}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: '12px' }}>
                <div>
                  <label style={modalLabelStyle}>Data do Documento</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={draft.docDate}
                    onChange={(e) => setDraft({ ...draft, docDate: e.target.value })}
                    placeholder="DD/MM/AAAA"
                    style={modalInputStyle}
                  />
                </div>
                <div>
                  <label style={modalLabelStyle}>Início da Vigência</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={draft.startDate}
                    onChange={(e) => setDraft({ ...draft, startDate: e.target.value })}
                    placeholder="DD/MM/AAAA"
                    style={modalInputStyle}
                  />
                </div>
                <div>
                  <label style={modalLabelStyle}>Término / Vencimento</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={draft.endDate}
                    onChange={(e) => setDraft({ ...draft, endDate: e.target.value })}
                    placeholder="DD/MM/AAAA"
                    style={modalInputStyle}
                  />
                </div>
              </div>

              <div>
                <label style={modalLabelStyle}>Condições Financeiras (valor, vencimento, reajuste, multa, caução)</label>
                <textarea
                  rows={2}
                  maxLength={1500}
                  value={draft.financialTerms}
                  onChange={(e) => setDraft({ ...draft, financialTerms: e.target.value })}
                  style={{ ...modalInputStyle, resize: 'vertical' }}
                />
              </div>

              <div>
                <label style={modalLabelStyle}>Cláusulas Essenciais (rescisão, aviso prévio, obrigações)</label>
                <textarea
                  rows={3}
                  maxLength={2500}
                  value={draft.keyClauses}
                  onChange={(e) => setDraft({ ...draft, keyClauses: e.target.value })}
                  style={{ ...modalInputStyle, resize: 'vertical' }}
                />
              </div>

              <div>
                <label style={modalLabelStyle}>Observações Críticas</label>
                <textarea
                  rows={2}
                  maxLength={1500}
                  value={draft.notes}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  style={{ ...modalInputStyle, resize: 'vertical' }}
                />
              </div>

              <div>
                <label style={modalLabelStyle}>Resumo Fiel para Consulta da IA</label>
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={draft.rawSummary}
                  onChange={(e) => setDraft({ ...draft, rawSummary: e.target.value })}
                  style={{ ...modalInputStyle, resize: 'vertical' }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#CBD5E1', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.aiEnabled}
                  onChange={(e) => setDraft({ ...draft, aiEnabled: e.target.checked })}
                />
                <span>Autorizar a Alya a consultar este documento nas conversas deste ambiente</span>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
                <button
                  type="button"
                  disabled={isSavingDoc}
                  onClick={() => setIsReviewModalOpen(false)}
                  style={modalCancelButtonStyle}
                >
                  Cancelar
                </button>
                <button type="submit" disabled={isSavingDoc} style={modalSubmitButtonStyle}>
                  {isSavingDoc ? 'Salvando...' : editingDocId ? 'Salvar Alterações' : 'Salvar na Biblioteca'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= MODAL DE CONFIRMAÇÃO DE EXCLUSÃO ================= */}
      {deletingDoc && (
        <div style={modalBackdropStyle} onClick={() => setDeletingDoc(null)}>
          <div
            className="responsive-modal-card"
            role="dialog"
            aria-modal="true"
            style={modalBoxStyle}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 style={{ margin: '0 0 10px 0', fontSize: '18px', fontWeight: 600, color: '#F8FAFC' }}>
              Excluir da Biblioteca?
            </h2>
            <p style={{ margin: '0 0 18px 0', fontSize: '13.5px', color: '#94A3B8', lineHeight: 1.5 }}>
              O registro em texto <strong>{deletingDoc.title}</strong> ({deletingDoc.id}) será removido permanentemente deste ambiente e deixará de ser consultado pela Alya.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" onClick={() => setDeletingDoc(null)} style={modalCancelButtonStyle}>
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                style={{
                  ...modalSubmitButtonStyle,
                  backgroundColor: '#E11D48',
                  color: '#FFFFFF',
                }}
              >
                Sim, Excluir
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const modalBackdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'rgba(0,0,0,0.72)',
  backdropFilter: 'blur(4px)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '16px',
  boxSizing: 'border-box',
  zIndex: 2000,
};

const modalBoxStyle: React.CSSProperties = {
  backgroundColor: '#1C1E22',
  border: '1px solid #3D5A73',
  borderRadius: '16px',
  padding: '24px',
  maxWidth: '460px',
  width: '100%',
  maxHeight: '90vh',
  overflowY: 'auto',
  boxSizing: 'border-box',
  boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
};

const modalLabelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '12.5px',
  fontWeight: 600,
  color: '#94A3B8',
  marginBottom: '5px',
};

const modalInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '9px 12px',
  backgroundColor: '#121417',
  border: '1px solid #272C34',
  borderRadius: '7px',
  color: '#D9DEE4',
  fontSize: '13.5px',
  outline: 'none',
  boxSizing: 'border-box',
};

const modalCancelButtonStyle: React.CSSProperties = {
  padding: '10px 16px',
  backgroundColor: 'transparent',
  border: '1px solid #272C34',
  color: '#94A3B8',
  borderRadius: '7px',
  fontSize: '13px',
  cursor: 'pointer',
};

const modalSubmitButtonStyle: React.CSSProperties = {
  padding: '10px 20px',
  backgroundColor: '#2563EB',
  border: 'none',
  color: '#FFFFFF',
  borderRadius: '7px',
  fontSize: '13px',
  fontWeight: 600,
  cursor: 'pointer',
};
