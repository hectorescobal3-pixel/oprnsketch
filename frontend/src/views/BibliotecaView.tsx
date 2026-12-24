import React, { useState, useEffect, useRef, useMemo } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { AppStorage, LibraryDocument, LibraryCategory } from '../services/app-storage';
import { isSafeMediaUrl, sanitizePlainText } from '../security/sanitizer';
import { AiConversationalService } from '../services/ai-conversational-service';
import { SubscriptionPlan } from '../services/user-plan-service';
import { useToast } from '../hooks/useToast';
import { compressRasterImageDataUrl } from '../security/document-upload-validator';
import { getDynamicPlaybooksForProfile, PlaybookItem } from '../config/playbooksConfig';
import { sanitizeCustomProfessionText } from '../config/professionsConfig';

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
  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'ALL' | LibraryCategory>('ALL');
  const [isUploading, setIsUploading] = useState(false);
  const [hoveredDocId, setHoveredDocId] = useState<string | null>(null);

  // Rename & Preview Modal State
  const [docToRename, setDocToRename] = useState<LibraryDocument | null>(null);
  const [newFileName, setNewFileName] = useState('');
  const [previewDoc, setPreviewDoc] = useState<LibraryDocument | null>(null);

  // Toast Notification State
  const { toastMessage, showToast } = useToast(3200);

  // Playbooks Comerciais & IA State
  const [playbookTopic, setPlaybookTopic] = useState('');
  const [generatedPlaybook, setGeneratedPlaybook] = useState<string | null>(null);
  const [customPlaybookCards, setCustomPlaybookCards] = useState<PlaybookItem[] | null>(null);
  const [activeScenarioLabel, setActiveScenarioLabel] = useState<string | null>(null);
  const [playbookError, setPlaybookError] = useState<string | null>(null);
  const [isGeneratingPlaybook, setIsGeneratingPlaybook] = useState(false);
  const [profileTick, setProfileTick] = useState(0);

  const activeProfile = useMemo(() => {
    void profileTick;
    return AppStorage.getProfile(context.type);
  }, [context.type, profileTick]);

  const dynamicPlaybooks = useMemo(
    () => getDynamicPlaybooksForProfile(activeProfile.profession, activeProfile.segment),
    [activeProfile.profession, activeProfile.segment]
  );

  const displayedPlaybooks = customPlaybookCards || dynamicPlaybooks.playbooks;

  const handleGeneratePlaybook = async () => {
    const topic = sanitizePlainText(playbookTopic).trim().slice(0, 500);
    if (!topic) return;
    setIsGeneratingPlaybook(true);
    setPlaybookError(null);
    setGeneratedPlaybook(null);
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
      setGeneratedPlaybook(result.text);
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

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDocuments(AppStorage.getDocuments(context.type));
    setCustomPlaybookCards(null);
    setActiveScenarioLabel(null);
    setGeneratedPlaybook(null);
    setPlaybookError(null);
    setProfileTick((t) => t + 1);
    const onCloudSynced = () => {
      setDocuments(AppStorage.getDocuments(context.type));
      setProfileTick((t) => t + 1);
    };
    const onProfileUpdated = () => setProfileTick((t) => t + 1);
    window.addEventListener('opensketch:cloud-synced', onCloudSynced);
    window.addEventListener('opensketch:profile-updated', onProfileUpdated);
    return () => {
      window.removeEventListener('opensketch:cloud-synced', onCloudSynced);
      window.removeEventListener('opensketch:profile-updated', onProfileUpdated);
    };
  }, [context.type]);

  useEffect(() => {
    if (!docToRename && !previewDoc) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewDoc) setPreviewDoc(null);
        else if (docToRename) setDocToRename(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [docToRename, previewDoc]);

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const getCategoryLabel = (cat: LibraryCategory): string => {
    switch (cat) {
      case 'IMAGE':
        return 'Imagem / Fotografia';
      case 'VIDEO':
        return 'Vídeo';
      case 'PDF':
        return 'Documento PDF';
      default:
        return 'Arquivo';
    }
  };

  const getCategoryIcon = (cat: LibraryCategory): string => {
    switch (cat) {
      case 'IMAGE':
        return '🖼️';
      case 'VIDEO':
        return '🎬';
      case 'PDF':
        return '📕';
      default:
        return '📄';
    }
  };

  // ================= ABERTURA SEGURA EM MODAL REACT NATIVO =================
  const openDedicatedViewer = (doc: LibraryDocument) => {
    setPreviewDoc(doc);
  };

  const handleDownloadDocument = (doc: LibraryDocument) => {
    if (!isSafeMediaUrl(doc.contentDataUrl)) {
      showToast('⚠️ Conteúdo original indisponível localmente. Faça novo envio do arquivo.');
      return;
    }
    const a = document.createElement('a');
    a.href = doc.contentDataUrl!;
    a.download = sanitizePlainText(doc.fileName) || 'arquivo';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  // ================= UPLOAD DE ARQUIVOS (ÚNICO OU MÚLTIPLO) =================
  const handleFilesUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsUploading(true);
    let processed = 0;
    const addedDocs: LibraryDocument[] = [];
    let invalidCount = 0;

    const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
    const MAX_IMAGE_OR_PDF_BYTES = 5 * 1024 * 1024;
    let oversizedCount = 0;

    Array.from(files).forEach((file) => {
      // Validate category: exclusively safe raster IMAGE (no SVG), VIDEO, or PDF
      let category: LibraryCategory | null = null;
      if (ALLOWED_IMAGE_MIMES.has(file.type)) {
        category = 'IMAGE';
      } else if (file.type.startsWith('video/')) {
        category = 'VIDEO';
      } else if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        category = 'PDF';
      }

      if (!category) {
        invalidCount++;
        processed++;
        if (processed === files.length) {
          finishUpload(addedDocs, invalidCount, oversizedCount);
        }
        return;
      }

      if (category === 'PDF' && file.size > MAX_IMAGE_OR_PDF_BYTES) {
        oversizedCount++;
        processed++;
        if (processed === files.length) {
          finishUpload(addedDocs, invalidCount, oversizedCount);
        }
        return;
      }

      if (category === 'IMAGE') {
        const isCompressible =
          file.type === 'image/jpeg' || file.type === 'image/png' || file.type === 'image/webp';
        void (async () => {
          try {
            const compressed = isCompressible
              ? await compressRasterImageDataUrl(file, file.type, 1600, 0.82)
              : null;
            const finalSize = compressed ? compressed.sizeBytes : file.size;
            if (finalSize > MAX_IMAGE_OR_PDF_BYTES) {
              oversizedCount++;
              processed++;
              if (processed === files.length) {
                finishUpload(addedDocs, invalidCount, oversizedCount);
              }
              return;
            }
            const dataUrl =
              compressed?.dataUrl ||
              (await new Promise<string>((resolve, reject) => {
                const r = new FileReader();
                r.onload = () => resolve(String(r.result || ''));
                r.onerror = () => reject(new Error('READ_ERR'));
                r.readAsDataURL(file);
              }));
            const newDoc: LibraryDocument = {
              id: `ARQ-${Math.floor(100 + Math.random() * 900)}`,
              fileName: file.name,
              category: 'IMAGE',
              mimeType: compressed?.mimeType || file.type || 'image/png',
              fileSizeBytes: finalSize,
              uploadedAt: new Date().toLocaleString('pt-BR'),
              description: 'Arquivo de imagem adicionado pelo usuário.',
              contentDataUrl: dataUrl,
              aiAccessible: true,
            };
            const updated = AppStorage.addDocument(context.type, newDoc);
            addedDocs.push(newDoc);
            processed++;
            if (processed === files.length) {
              setDocuments(updated);
              finishUpload(addedDocs, invalidCount, oversizedCount);
            }
          } catch {
            processed++;
            if (processed === files.length) {
              finishUpload(addedDocs, invalidCount, oversizedCount);
            }
          }
        })();
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : undefined;

        const newDoc: LibraryDocument = {
          id: `ARQ-${Math.floor(100 + Math.random() * 900)}`,
          fileName: file.name,
          category,
          mimeType: file.type || (category === 'PDF' ? 'application/pdf' : category === 'VIDEO' ? 'video/mp4' : 'image/png'),
          fileSizeBytes: file.size,
          uploadedAt: new Date().toLocaleString('pt-BR'),
          description: `Arquivo ${getCategoryLabel(category).toLowerCase()} adicionado pelo usuário.`,
          contentDataUrl: dataUrl,
          aiAccessible: true,
        };

        const updated = AppStorage.addDocument(context.type, newDoc);
        addedDocs.push(newDoc);
        processed++;

        if (processed === files.length) {
          setDocuments(updated);
          finishUpload(addedDocs, invalidCount, oversizedCount);
        }
      };

      reader.onerror = () => {
        processed++;
        if (processed === files.length) {
          finishUpload(addedDocs, invalidCount, oversizedCount);
        }
      };

      // For PDFs, read as Data URL
      if (category === 'PDF') {
        reader.readAsDataURL(file);
      } else {
        // For video files, we can read as data URL if small, or keep lightweight
        if (file.size < 10 * 1024 * 1024) {
          reader.readAsDataURL(file);
        } else {
          const newDoc: LibraryDocument = {
            id: `ARQ-${Math.floor(100 + Math.random() * 900)}`,
            fileName: file.name,
            category: 'VIDEO',
            mimeType: file.type || 'video/mp4',
            fileSizeBytes: file.size,
            uploadedAt: new Date().toLocaleString('pt-BR'),
            description: `Vídeo enviado pelo usuário em formato ${file.type || 'mp4'}.`,
            aiAccessible: true,
          };
          const updated = AppStorage.addDocument(context.type, newDoc);
          addedDocs.push(newDoc);
          processed++;
          if (processed === files.length) {
            setDocuments(updated);
            finishUpload(addedDocs, invalidCount, oversizedCount);
          }
        }
      }
    });

    // Reset input
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const finishUpload = (added: LibraryDocument[], invalid: number, oversized = 0) => {
    setIsUploading(false);
    if (added.length > 0) {
      showToast(`${added.length} arquivo(s) adicionado(s) com sucesso à Biblioteca!`);
    }
    if (oversized > 0) {
      showToast(
        `${oversized} arquivo(s) excederam o limite máximo de 5 MB para Imagens/PDFs e foram ignorados.`,
        5500
      );
    }
    if (invalid > 0) {
      showToast(
        `${invalid} arquivo(s) foram ignorados. Formatos aceitos: JPEG, PNG, WEBP, GIF, Vídeos e PDF.`,
        5000
      );
    }
  };

  // ================= AÇÕES: BAIXAR, RENOMEAR, EXCLUIR E ALTERNAR IA =================
  const handleDownload = (doc: LibraryDocument, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();

    if (doc.contentDataUrl) {
      const a = document.createElement('a');
      a.href = doc.contentDataUrl;
      a.download = doc.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast(`Download de "${doc.fileName}" iniciado.`);
    } else {
      const content = `OPENsketch Arquivo: ${doc.fileName}\nID: ${doc.id}\nTipo: ${doc.mimeType}\nTamanho: ${formatFileSize(
        doc.fileSizeBytes
      )}\nData: ${doc.uploadedAt}\n\nDescrição: ${doc.description || 'N/A'}`;
      const blob = new Blob([content], { type: doc.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast(`Download de "${doc.fileName}" iniciado.`);
    }
  };

  const handleOpenRename = (doc: LibraryDocument, e: React.MouseEvent) => {
    e.stopPropagation();
    setDocToRename(doc);
    setNewFileName(doc.fileName);
  };

  const handleSaveRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!docToRename || !newFileName.trim()) return;

    const updated = AppStorage.updateDocument(context.type, docToRename.id, {
      fileName: newFileName.trim(),
    });
    setDocuments(updated);
    showToast(`Arquivo renomeado para "${newFileName.trim()}".`);
    setDocToRename(null);
  };

  const handleDelete = (doc: LibraryDocument, e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.confirm(`Tem certeza que deseja excluir o arquivo "${doc.fileName}" da biblioteca?`)) {
      const updated = AppStorage.deleteDocument(context.type, doc.id);
      setDocuments(updated);
      showToast(`Arquivo "${doc.fileName}" removido.`);
    }
  };

  const handleToggleAiAccess = (doc: LibraryDocument, e: React.MouseEvent) => {
    e.stopPropagation();
    const current = doc.aiAccessible !== false;
    const updated = AppStorage.updateDocument(context.type, doc.id, {
      aiAccessible: !current,
    });
    setDocuments(updated);
    showToast(`Consulta da IA para "${doc.fileName}": ${!current ? 'Habilitada' : 'Desabilitada'}.`);
  };

  // ================= FILTROS E PESQUISA =================
  const filteredDocs = documents.filter((doc) => {
    const matchesCategory = selectedCategory === 'ALL' || doc.category === selectedCategory;
    const term = searchTerm.toLowerCase().trim();
    if (!term) return matchesCategory;

    const matchesSearch =
      doc.fileName.toLowerCase().includes(term) ||
      doc.id.toLowerCase().includes(term) ||
      doc.category.toLowerCase().includes(term) ||
      getCategoryLabel(doc.category).toLowerCase().includes(term) ||
      (doc.description && doc.description.toLowerCase().includes(term));

    return matchesCategory && matchesSearch;
  });

  const countAll = documents.length;
  const countImages = documents.filter((d) => d.category === 'IMAGE').length;
  const countVideos = documents.filter((d) => d.category === 'VIDEO').length;
  const countPdfs = documents.filter((d) => d.category === 'PDF').length;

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
          marginBottom: '24px',
          borderBottom: '1px solid #1C1E22',
          paddingBottom: '20px',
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
                color: context.type === 'CORPORATE' ? '#3D5A73' : '#8A96A3',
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
            Armazenamento e visualização de imagens, vídeos e documentos PDF autorizados para consulta da IA.
          </p>
        </div>

        {/* Botão Principal: Adicionar arquivos (envio único ou múltiplo) */}
        <div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,video/*,application/pdf"
            style={{ display: 'none' }}
            disabled={isUploading}
            onChange={handleFilesUpload}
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
            disabled={isUploading}
            style={{
              padding: '12px 22px',
              backgroundColor: '#3D5A73',
              color: '#D9DEE4',
              borderRadius: '8px',
              border: 'none',
              fontSize: '14px',
              fontWeight: 600,
              cursor: isUploading ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              boxShadow: '0 0 16px rgba(61,90,115,0.4)',
              transition: 'all 0.2s ease',
            }}
          >
            <span style={{ fontSize: '16px' }}>{isUploading ? '⏳' : '+'}</span>
            <span>{isUploading ? 'Adicionando...' : 'Adicionar arquivos'}</span>
          </button>
        </div>
      </div>

      {/* Category Filter Chips (Exclusively 3 Groups + All) */}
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
            transition: 'all 0.15s ease',
          }}
        >
          <span>📁 Todos os Arquivos</span>
          <span style={{ fontSize: '11px', opacity: 0.8, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countAll}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedCategory('IMAGE')}
          style={{
            padding: '8px 16px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: selectedCategory === 'IMAGE' ? 600 : 400,
            backgroundColor: selectedCategory === 'IMAGE' ? '#10B981' : '#1C1E22',
            color: selectedCategory === 'IMAGE' ? '#FFFFFF' : '#8A96A3',
            border: selectedCategory === 'IMAGE' ? '1px solid #059669' : '1px solid #272C34',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            transition: 'all 0.15s ease',
          }}
        >
          <span>🖼️ Imagens e Fotografias</span>
          <span style={{ fontSize: '11px', opacity: 0.8, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countImages}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedCategory('VIDEO')}
          style={{
            padding: '8px 16px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: selectedCategory === 'VIDEO' ? 600 : 400,
            backgroundColor: selectedCategory === 'VIDEO' ? '#3D5A73' : '#1C1E22',
            color: selectedCategory === 'VIDEO' ? '#FFFFFF' : '#8A96A3',
            border: selectedCategory === 'VIDEO' ? '1px solid #4A6D8C' : '1px solid #272C34',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            transition: 'all 0.15s ease',
          }}
        >
          <span>🎬 Vídeos</span>
          <span style={{ fontSize: '11px', opacity: 0.8, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countVideos}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedCategory('PDF')}
          style={{
            padding: '8px 16px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: selectedCategory === 'PDF' ? 600 : 400,
            backgroundColor: selectedCategory === 'PDF' ? '#D97706' : '#1C1E22',
            color: selectedCategory === 'PDF' ? '#FFFFFF' : '#8A96A3',
            border: selectedCategory === 'PDF' ? '1px solid #B45309' : '1px solid #272C34',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            transition: 'all 0.15s ease',
          }}
        >
          <span>📕 Documentos PDF</span>
          <span style={{ fontSize: '11px', opacity: 0.8, backgroundColor: 'rgba(0,0,0,0.2)', padding: '1px 6px', borderRadius: '10px' }}>
            {countPdfs}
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
          placeholder="Pesquisar arquivos por nome, ID ou tipo..."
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
          {filteredDocs.length} de {documents.length} arquivo(s)
        </span>
      </div>

      {/* Documents Table with Interactivity and Hover */}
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
              <th style={{ padding: '14px 18px', width: '100px' }}>ID</th>
              <th style={{ padding: '14px 18px' }}>Nome do Arquivo</th>
              <th style={{ padding: '14px 18px', width: '170px' }}>Categoria</th>
              <th style={{ padding: '14px 18px', width: '120px' }}>Tamanho</th>
              <th style={{ padding: '14px 18px', width: '150px' }}>Data de Inclusão</th>
              <th style={{ padding: '14px 18px', width: '130px' }}>Consulta IA</th>
              <th style={{ padding: '14px 18px', textAlign: 'right', width: '230px' }}>Ações</th>
            </tr>
          </thead>
          <tbody>
            {filteredDocs.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: '48px', textAlign: 'center', color: '#8A96A3' }}>
                  <div style={{ fontSize: '32px', marginBottom: '8px' }}>📂</div>
                  <div style={{ fontSize: '15px', fontWeight: 500, color: '#D9DEE4' }}>
                    Nenhum arquivo encontrado
                  </div>
                  <div style={{ fontSize: '13px', marginTop: '4px' }}>
                    Utilize o botão "+ Adicionar arquivos" acima para carregar imagens, vídeos ou PDFs.
                  </div>
                </td>
              </tr>
            ) : (
              filteredDocs.map((doc) => {
                const isHovered = hoveredDocId === doc.id;
                return (
                  <tr
                    key={doc.id}
                    onClick={() => openDedicatedViewer(doc)}
                    onMouseEnter={() => setHoveredDocId(doc.id)}
                    onMouseLeave={() => setHoveredDocId(null)}
                    title="Clique para abrir e visualizar este arquivo em uma nova aba dedicada"
                    style={{
                      borderBottom: '1px solid #22262C',
                      backgroundColor: isHovered ? '#1F242C' : 'transparent',
                      cursor: 'pointer',
                      transition: 'background-color 0.15s ease, border-color 0.15s ease',
                    }}
                  >
                    {/* ID */}
                    <td style={{ padding: '14px 18px', color: '#8A96A3', fontFamily: 'monospace', fontSize: '12px' }}>
                      {doc.id}
                    </td>

                    {/* Nome do Arquivo */}
                    <td style={{ padding: '14px 18px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span style={{ fontSize: '18px' }}>{getCategoryIcon(doc.category)}</span>
                        <div>
                          <div
                            style={{
                              fontWeight: 600,
                              color: isHovered ? '#FFFFFF' : '#D9DEE4',
                              transition: 'color 0.15s ease',
                            }}
                          >
                            {doc.fileName}
                          </div>
                          {doc.description && (
                            <div
                              style={{
                                fontSize: '11px',
                                color: '#8A96A3',
                                maxWidth: '380px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {doc.description}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Categoria */}
                    <td style={{ padding: '14px 18px' }}>
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: 600,
                          padding: '3px 8px',
                          borderRadius: '4px',
                          backgroundColor:
                            doc.category === 'IMAGE'
                              ? 'rgba(16, 185, 129, 0.15)'
                              : doc.category === 'VIDEO'
                              ? 'rgba(61, 90, 115, 0.25)'
                              : 'rgba(245, 158, 11, 0.15)',
                          color:
                            doc.category === 'IMAGE'
                              ? '#6EE7B7'
                              : doc.category === 'VIDEO'
                              ? '#93C5FD'
                              : '#FCD34D',
                          border: `1px solid ${
                            doc.category === 'IMAGE'
                              ? 'rgba(16, 185, 129, 0.3)'
                              : doc.category === 'VIDEO'
                              ? 'rgba(61, 90, 115, 0.4)'
                              : 'rgba(245, 158, 11, 0.3)'
                          }`,
                        }}
                      >
                        {getCategoryLabel(doc.category)}
                      </span>
                    </td>

                    {/* Tamanho */}
                    <td style={{ padding: '14px 18px', color: '#8A96A3', fontSize: '12px' }}>
                      {formatFileSize(doc.fileSizeBytes)}
                    </td>

                    {/* Data de Inclusão */}
                    <td style={{ padding: '14px 18px', color: '#8A96A3', fontSize: '12px' }}>
                      {doc.uploadedAt}
                    </td>

                    {/* Consulta IA Toggle */}
                    <td style={{ padding: '14px 18px' }}>
                      <button
                        type="button"
                        onClick={(e) => handleToggleAiAccess(doc, e)}
                        title="Clique para alternar permissão de consulta pela IA"
                        style={{
                          border: 'none',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '2px 6px',
                          borderRadius: '4px',
                          backgroundColor: doc.aiAccessible !== false ? '#064E3B' : '#1E293B',
                          color: doc.aiAccessible !== false ? '#6EE7B7' : '#94A3B8',
                          fontSize: '11px',
                          fontWeight: 600,
                        }}
                      >
                        <span>🤖</span>
                        <span>{doc.aiAccessible !== false ? 'Autorizado' : 'Restrito'}</span>
                      </button>
                    </td>

                    {/* Ações: Visualizar, Baixar, Renomear, Excluir */}
                    <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                        {/* Visualizar (Nova Aba) */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openDedicatedViewer(doc);
                          }}
                          title="Abrir e visualizar arquivo"
                          style={{
                            padding: '6px 10px',
                            backgroundColor: '#3D5A73',
                            border: 'none',
                            borderRadius: '6px',
                            color: '#D9DEE4',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          👁️ Visualizar
                        </button>

                        {/* Baixar */}
                        <button
                          type="button"
                          aria-label={`Baixar ${doc.fileName}`}
                          onClick={(e) => handleDownload(doc, e)}
                          title="Fazer download deste arquivo"
                          style={{
                            padding: '6px 8px',
                            backgroundColor: '#121417',
                            border: '1px solid #272C34',
                            borderRadius: '6px',
                            color: '#D9DEE4',
                            fontSize: '12px',
                            cursor: 'pointer',
                          }}
                        >
                          ⬇️
                        </button>

                        {/* Renomear */}
                        <button
                          type="button"
                          onClick={(e) => {
                            if (isFreeReadOnly) {
                              e.stopPropagation();
                              onRequestUpgrade?.('essential_monthly', 'Editar Arquivos na Biblioteca');
                              return;
                            }
                            handleOpenRename(doc, e);
                          }}
                          title="Renomear este arquivo"
                          aria-label={`Renomear ${doc.fileName}`}
                          style={{
                            padding: '6px 8px',
                            backgroundColor: '#121417',
                            border: '1px solid #272C34',
                            borderRadius: '6px',
                            color: '#D9DEE4',
                            fontSize: '12px',
                            cursor: 'pointer',
                          }}
                        >
                          ✏️
                        </button>

                        {/* Excluir */}
                        <button
                          type="button"
                          onClick={(e) => handleDelete(doc, e)}
                          title="Excluir arquivo da biblioteca"
                          aria-label={`Excluir ${doc.fileName}`}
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
                  setGeneratedPlaybook(null);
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

        {generatedPlaybook && !playbookError && (
          <div
            style={{
              marginTop: '14px',
              backgroundColor: '#121417',
              border: '1px solid #3B5B78',
              borderRadius: '10px',
              padding: '14px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div
              style={{
                fontSize: '13px',
                color: '#E2E8F0',
                lineHeight: 1.6,
                whiteSpace: 'pre-wrap',
              }}
            >
              {generatedPlaybook}
            </div>
            <div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard?.writeText(generatedPlaybook);
                    showToast('✓ Script copiado para a área de transferência!');
                  } catch {
                    showToast('Não foi possível copiar automaticamente. Selecione o texto manualmente.');
                  }
                }}
                style={{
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
          </div>
        )}
      </div>

      {/* ================= MODAL DE RENOMEAR ARQUIVO ================= */}
      {docToRename && (
        <div style={modalBackdropStyle} onClick={() => setDocToRename(null)}>
          <div
            className="responsive-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-doc-title"
            style={modalBoxStyle}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 id="rename-doc-title" style={{ margin: 0, fontSize: '18px', fontWeight: 600, color: '#D9DEE4' }}>
                Renomear Arquivo
              </h2>
              <button
                type="button"
                aria-label="Fechar modal"
                onClick={() => setDocToRename(null)}
                style={{ background: 'none', border: 'none', color: '#8A96A3', fontSize: '20px', cursor: 'pointer', minWidth: '40px', minHeight: '40px' }}
              >
                ✕
              </button>
            </div>

            <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#8A96A3' }}>
              Altere o nome de exibição do arquivo <strong>{docToRename.id}</strong> ({getCategoryLabel(docToRename.category)}).
            </p>

            <form onSubmit={handleSaveRename}>
              <div style={{ marginBottom: '20px' }}>
                <label style={modalLabelStyle}>Novo Nome do Arquivo</label>
                <input
                  type="text"
                  required
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  style={modalInputStyle}
                  autoFocus
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setDocToRename(null)}
                  style={modalCancelButtonStyle}
                >
                  Cancelar
                </button>
                <button type="submit" style={modalSubmitButtonStyle}>
                  Salvar Nome
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= MODAL REACT NATIVO E SEGURO PARA PREVIEW DE MÍDIA ================= */}
      {previewDoc && (
        <div
          style={{ ...modalBackdropStyle, padding: '16px' }}
          onClick={() => setPreviewDoc(null)}
        >
          <div
            className="responsive-modal-card"
            role="dialog"
            aria-modal="true"
            aria-label={sanitizePlainText(previewDoc.fileName)}
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: '#1C1E22',
              border: '1px solid #3D5A73',
              borderRadius: '16px',
              width: '100%',
              maxWidth: '900px',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 16px 48px rgba(0,0,0,0.75)',
            }}
          >
            <div
              style={{
                padding: '16px 22px',
                borderBottom: '1px solid #272C34',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px',
                backgroundColor: '#16191E',
              }}
            >
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <div style={{ fontSize: '16px', fontWeight: 600, color: '#D9DEE4', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {getCategoryIcon(previewDoc.category)} {sanitizePlainText(previewDoc.fileName)}
                </div>
                <div style={{ fontSize: '12px', color: '#8A96A3', marginTop: '2px' }}>
                  {getCategoryLabel(previewDoc.category)} • {formatFileSize(previewDoc.fileSizeBytes)} • Enviado em {previewDoc.uploadedAt}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                {isSafeMediaUrl(previewDoc.contentDataUrl) && (
                  <button
                    type="button"
                    onClick={() => handleDownloadDocument(previewDoc)}
                    style={modalSubmitButtonStyle}
                  >
                    ⬇ Baixar
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Fechar visualização"
                  onClick={() => setPreviewDoc(null)}
                  style={{ background: 'none', border: 'none', color: '#8A96A3', fontSize: '20px', cursor: 'pointer', padding: '4px 8px' }}
                >
                  ✕
                </button>
              </div>
            </div>

            <div
              style={{
                flex: 1,
                overflow: 'auto',
                padding: '24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: '#0E1013',
                minHeight: '360px',
              }}
            >
              {!isSafeMediaUrl(previewDoc.contentDataUrl) ? (
                <div style={{ textAlign: 'center', color: '#8A96A3', maxWidth: '420px' }}>
                  <div style={{ fontSize: '42px', marginBottom: '12px' }}>📂</div>
                  <div style={{ fontSize: '15px', fontWeight: 600, color: '#D9DEE4', marginBottom: '6px' }}>
                    Nenhuma mídia carregada localmente
                  </div>
                  <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5 }}>
                    Este arquivo ainda não possui conteúdo binário disponível no armazenamento local. Envie o arquivo novamente para visualizar ou reproduzir.
                  </p>
                </div>
              ) : previewDoc.category === 'IMAGE' ? (
                <img
                  src={previewDoc.contentDataUrl}
                  alt={sanitizePlainText(previewDoc.fileName)}
                  style={{ maxWidth: '100%', maxHeight: '70vh', borderRadius: '8px', objectFit: 'contain' }}
                />
              ) : previewDoc.category === 'VIDEO' ? (
                <video
                  src={previewDoc.contentDataUrl}
                  controls
                  playsInline
                  style={{ maxWidth: '100%', maxHeight: '70vh', borderRadius: '8px', backgroundColor: '#000' }}
                >
                  Seu navegador não suporta a reprodução deste vídeo.
                </video>
              ) : (
                <iframe
                  title={sanitizePlainText(previewDoc.fileName)}
                  src={previewDoc.contentDataUrl}
                  sandbox=""
                  style={{ width: '100%', height: '70vh', border: 'none', borderRadius: '8px', backgroundColor: '#FFF' }}
                />
              )}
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
  backgroundColor: 'rgba(0,0,0,0.7)',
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
  padding: '28px',
  maxWidth: '440px',
  width: '100%',
  maxHeight: '90vh',
  overflowY: 'auto',
  boxSizing: 'border-box',
  boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
};

const modalLabelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '13px',
  color: '#8A96A3',
  marginBottom: '6px',
};

const modalInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '10px 12px',
  backgroundColor: '#121417',
  border: '1px solid #272C34',
  borderRadius: '6px',
  color: '#D9DEE4',
  fontSize: '14px',
  outline: 'none',
  boxSizing: 'border-box',
};

const modalCancelButtonStyle: React.CSSProperties = {
  padding: '10px 16px',
  backgroundColor: 'transparent',
  border: '1px solid #272C34',
  color: '#8A96A3',
  borderRadius: '6px',
  fontSize: '13px',
  cursor: 'pointer',
};

const modalSubmitButtonStyle: React.CSSProperties = {
  padding: '10px 20px',
  backgroundColor: '#3D5A73',
  border: 'none',
  color: '#D9DEE4',
  borderRadius: '6px',
  fontSize: '13px',
  fontWeight: 600,
  cursor: 'pointer',
  boxShadow: '0 0 12px rgba(61,90,115,0.3)',
};
