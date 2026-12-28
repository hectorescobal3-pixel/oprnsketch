import React, { useState, useEffect, useRef } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { AppStorage, AdItem } from '../services/app-storage';
import { sanitizeAndCompressImage } from '../security/file-security';
import { sanitizePlainText } from '../security/sanitizer';
import { useToast } from '../hooks/useToast';
import { resolveProfessionConfig } from '../config/professionsConfig';
import { fetchWithAuthRetry } from '../services/firebase-client';
import { getApiBaseUrl } from '../services/user-plan-service';

interface AnunciosViewProps {
  context?: WorkspaceContext;
}

export const AnunciosView: React.FC<AnunciosViewProps> = ({ context }) => {
  const scope = context?.type || 'PERSONAL';
  const [ads, setAds] = useState<AdItem[]>([]);
  const [activeFormatFilter, setActiveFormatFilter] = useState<'TODOS' | AdItem['format']>('TODOS');
  const { toastMessage: notification, showToast } = useToast(3500);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMediaMode, setModalMediaMode] = useState<'image' | 'video'>('image');
  const [isSaving, setIsSaving] = useState(false);
  const [isGeneratingIdea, setIsGeneratingIdea] = useState(false);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [isGeneratingVideo, setIsGeneratingVideo] = useState(false);
  const [videoProgressText, setVideoProgressText] = useState('');
  const [videoErrorText, setVideoErrorText] = useState<string | null>(null);
  const videoPollingCancelledRef = useRef(false);
  const [copiedAdId, setCopiedAdId] = useState<string | null>(null);
  const [editingAd, setEditingAd] = useState<AdItem | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formFormat, setFormFormat] = useState<AdItem['format']>('9:16');
  const [formObjective, setFormObjective] = useState<'organic' | 'paid'>('organic');
  const [formCaption, setFormCaption] = useState('');
  const [formCta, setFormCta] = useState('');
  const [internalVisualDirection, setInternalVisualDirection] = useState('');
  const [formImagePreview, setFormImagePreview] = useState<string | null>(null);
  const [formVideoPreview, setFormVideoPreview] = useState<string | null>(null);
  const [useReferenceImage, setUseReferenceImage] = useState<boolean>(true);
  const [isCompressingImage, setIsCompressingImage] = useState(false);
  const [profileTick, setProfileTick] = useState(0);
  void profileTick;

  const profile = AppStorage.getProfile(scope);
  const currentProfession =
    (profile.segment && profile.segment.trim()) ||
    profile.profession ||
    (scope === 'CORPORATE' ? 'Minha Empresa' : 'Meu Trabalho');

  const getTailoredAdTemplate = (prof: string) => {
    const resolved = resolveProfessionConfig(prof, profile.segment, profile.clientRegistrationModeOverride);
    return resolved.adTemplate;
  };

  useEffect(() => {
    setAds(AppStorage.getAds(scope));
    const onCloudSynced = () => {
      setAds(AppStorage.getAds(scope));
      setProfileTick((t) => t + 1);
    };
    const onProfileUpdated = () => setProfileTick((t) => t + 1);
    window.addEventListener('opensketch:cloud-synced', onCloudSynced);
    window.addEventListener('opensketch:profile-updated', onProfileUpdated);
    return () => {
      window.removeEventListener('opensketch:cloud-synced', onCloudSynced);
      window.removeEventListener('opensketch:profile-updated', onProfileUpdated);
    };
  }, [scope]);

  useEffect(() => {
    if (!isModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) {
        setIsModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isModalOpen, isSaving]);

  const videoObjectUrlRef = useRef<string | null>(null);

  const setEphemeralVideoPreview = (nextUrl: string | null) => {
    if (videoObjectUrlRef.current && videoObjectUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(videoObjectUrlRef.current);
      videoObjectUrlRef.current = null;
    }
    if (nextUrl && nextUrl.startsWith('blob:')) {
      videoObjectUrlRef.current = nextUrl;
    }
    setFormVideoPreview(nextUrl);
  };

  useEffect(() => {
    return () => {
      videoPollingCancelledRef.current = true;
      if (videoObjectUrlRef.current && videoObjectUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(videoObjectUrlRef.current);
        videoObjectUrlRef.current = null;
      }
    };
  }, []);

  const handleCloseModal = () => {
    videoPollingCancelledRef.current = true;
    setIsGeneratingVideo(false);
    setVideoProgressText('');
    setVideoErrorText(null);
    setEphemeralVideoPreview(null);
    setIsModalOpen(false);
  };

  const handleOpenCreateModal = () => {
    videoPollingCancelledRef.current = true;
    setEditingAd(null);
    setModalMediaMode('image');
    setFormTitle('');
    setFormFormat('9:16');
    setFormObjective('organic');
    setFormCaption('');
    setFormCta('');
    setInternalVisualDirection('');
    setFormImagePreview(null);
    setEphemeralVideoPreview(null);
    setVideoErrorText(null);
    setVideoProgressText('');
    setUseReferenceImage(true);
    setIsSaving(false);
    setIsGeneratingIdea(false);
    setIsGeneratingImage(false);
    setIsGeneratingVideo(false);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (ad: AdItem, initialMode: 'image' | 'video' = 'image') => {
    videoPollingCancelledRef.current = true;
    setEditingAd(ad);
    setModalMediaMode(initialMode);
    setFormTitle(ad.title);
    setFormFormat(initialMode === 'video' && ad.format === '1:1' ? '9:16' : ad.format);
    setFormObjective(ad.objective === 'paid' ? 'paid' : 'organic');
    setFormCaption(ad.caption || '');
    setFormCta(ad.scriptScenes?.cta || '');
    setInternalVisualDirection(ad.visualDirection || '');
    setFormImagePreview(ad.imageUrl || null);
    setEphemeralVideoPreview(null);
    setVideoErrorText(null);
    setVideoProgressText('');
    setUseReferenceImage(Boolean(ad.imageUrl));
    setIsSaving(false);
    setIsGeneratingIdea(false);
    setIsGeneratingImage(false);
    setIsGeneratingVideo(false);
    setIsModalOpen(true);
  };

  const handleSwitchMediaMode = (mode: 'image' | 'video') => {
    setModalMediaMode(mode);
    setVideoErrorText(null);
    if (mode === 'video' && formFormat === '1:1') {
      setFormFormat('9:16');
    }
  };

  const buildReferenceImagePayload = (): {
    referenceImageBase64?: string;
  } => {
    if (!useReferenceImage || !formImagePreview) return {};
    if (formImagePreview.startsWith('data:image/')) {
      return { referenceImageBase64: formImagePreview };
    }
    return {};
  };

  const handleDownloadMedia = async (url: string, title: string, ext: 'jpg' | 'mp4') => {
    const slug =
      String(title || 'criativo')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'criativo';
    const fileName = `opensketch-${slug}.${ext}`;

    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      showToast(ext === 'mp4' ? '✓ Download do vídeo iniciado!' : '✓ Download da imagem iniciado!');
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
      showToast('Abrimos a mídia em nova aba para você salvar.', 3500);
    }
  };

  const handleCopyCaption = async (ad: AdItem) => {
    const parts: string[] = [];
    if (ad.caption?.trim()) {
      parts.push(ad.caption.trim());
    } else if (ad.title?.trim()) {
      parts.push(ad.title.trim());
    }
    const textToCopy = parts.join('\n\n');
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedAdId(ad.id);
      showToast('✓ Legenda copiada para a área de transferência!');
      window.setTimeout(() => {
        setCopiedAdId((prev) => (prev === ad.id ? null : prev));
      }, 2200);
    } catch {
      showToast('Não foi possível copiar automaticamente. Selecione e copie o texto.', 3500);
    }
  };

  const handleGenerateIdeaWithAi = async () => {
    if (isGeneratingIdea) return;
    setIsGeneratingIdea(true);
    try {
      const apiBase = getApiBaseUrl();
      const response = await fetchWithAuthRetry(`${apiBase}/api/ads/generate-idea`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Workspace-Context': scope === 'CORPORATE' ? 'corporate' : 'personal',
        },
        body: JSON.stringify({
          profession: profile.profession || undefined,
          segment: profile.segment || undefined,
          format: formFormat,
          objective: formObjective,
          topic: formTitle.trim() ? formTitle.trim().slice(0, 260) : undefined,
        }),
      });

      if (!response.ok) {
        const errPayload = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(errPayload.message || `HTTP ${response.status}`);
      }

      const data = (await response.json()) as {
        title?: string;
        caption?: string;
        scriptScenes?: { hook?: string; development?: string; cta?: string } | null;
        visualDirection?: string;
        specialistBadge?: string;
      };

      if (data.title) setFormTitle(data.title);
      if (data.caption) setFormCaption(data.caption);
      if (data.scriptScenes?.cta) {
        setFormCta(data.scriptScenes.cta);
      } else {
        setFormCta('Me chama no WhatsApp agora para ver as opções.');
      }
      if (data.visualDirection) {
        setInternalVisualDirection(data.visualDirection);
      }

      showToast(
        `✨ Ideia gerada por ${data.specialistBadge || (formObjective === 'paid' ? 'Lois • Anúncios' : 'Clowe • Marketing')}!`
      );
    } catch (err: unknown) {
      const tpl = getTailoredAdTemplate(profile.profession || currentProfession);
      if (!formTitle.trim()) setFormTitle(tpl.title);
      if (!formCaption.trim()) setFormCaption(tpl.caption);
      const msg =
        err instanceof Error && err.message && !err.message.startsWith('HTTP ')
          ? `${err.message} Aplicamos um modelo base para você editar.`
          : 'Servidor de IA indisponível agora. Aplicamos um modelo base para você continuar.';
      showToast(msg, 4500);
    } finally {
      setIsGeneratingIdea(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsCompressingImage(true);
    try {
      const compressedDataUrl = await sanitizeAndCompressImage(file, 1080, 0.82);
      setFormImagePreview(compressedDataUrl);
      setUseReferenceImage(true);
      showToast('✓ Imagem pronta na sessão para visualizar, baixar ou usar como referência na IA.');
    } catch (err: unknown) {
      if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
        console.warn('OPENsketch File Armor: Upload bloqueado por segurança:', err);
      }
      const errMsg = err instanceof Error && err.message ? err.message : 'Arquivo não permitido ou inválido. Envie apenas fotos JPG, PNG ou WEBP.';
      showToast(errMsg, 4500);
      setFormImagePreview(null);
      if (e.target) e.target.value = '';
    } finally {
      setIsCompressingImage(false);
    }
  };

  const handleGenerateImageWithAi = async () => {
    if (isGeneratingImage || isCompressingImage) return;
    const refPayload = buildReferenceImagePayload();
    if (!internalVisualDirection.trim() && !formTitle.trim() && !formCaption.trim() && !refPayload.referenceImageBase64) {
      showToast('Preencha o nome do anúncio, descreva a ideia ou clique em "Sugerir ideia" primeiro.', 4000);
      return;
    }

    setIsGeneratingImage(true);
    try {
      const apiBase = getApiBaseUrl();
      const response = await fetchWithAuthRetry(`${apiBase}/api/ads/generate-image`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Workspace-Context': scope === 'CORPORATE' ? 'corporate' : 'personal',
        },
        body: JSON.stringify({
          visualDirection:
            internalVisualDirection.trim() ||
            [formCaption.trim(), formCta.trim()].filter(Boolean).join(' — ').slice(0, 600) ||
            undefined,
          title: formTitle.trim() || undefined,
          caption: formCaption.trim() || undefined,
          profession: profile.profession || undefined,
          segment: profile.segment || undefined,
          format: formFormat,
          ...refPayload,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        imageDataUrl?: string;
        message?: string;
        error?: string;
      };

      if (!response.ok || !data.imageDataUrl) {
        throw new Error(
          data.message ||
            (response.status === 403
              ? 'A geração de arte com IA está disponível nos planos Essencial e Vitalício.'
              : 'Não foi possível gerar a arte agora. Você pode anexar uma foto do computador.')
        );
      }

      setFormImagePreview(data.imageDataUrl);
      setUseReferenceImage(true);
      showToast('🎨 Arte gerada com IA! Baixe agora ou use como referência.');
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível gerar a arte com IA neste momento.';
      showToast(msg, 5000);
    } finally {
      setIsGeneratingImage(false);
    }
  };

  const handleCancelVideoWait = () => {
    videoPollingCancelledRef.current = true;
    setIsGeneratingVideo(false);
    setVideoProgressText('');
    showToast('Espera do vídeo cancelada.');
  };

  const handleGenerateVideoWithAi = async () => {
    if (isGeneratingVideo || isGeneratingImage || isCompressingImage) return;
    const targetFormat: '9:16' | '16:9' = formFormat === '16:9' ? '16:9' : '9:16';
    const refPayload = buildReferenceImagePayload();

    if (
      !formTitle.trim() &&
      !formCaption.trim() &&
      !internalVisualDirection.trim() &&
      !refPayload.referenceImageBase64
    ) {
      showToast('Preencha o nome do anúncio, descreva a ideia ou escolha uma foto base antes de gerar o vídeo.', 4000);
      return;
    }

    setEphemeralVideoPreview(null);
    setVideoErrorText(null);
    videoPollingCancelledRef.current = false;
    setIsGeneratingVideo(true);
    setVideoProgressText(
      refPayload.referenceImageBase64
        ? 'Enviando sua foto base para animação em vídeo...'
        : 'Enviando anúncio para renderização do vídeo com IA...'
    );

    try {
      const apiBase = getApiBaseUrl();
      const startRes = await fetchWithAuthRetry(`${apiBase}/api/ads/generate-video`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Workspace-Context': scope === 'CORPORATE' ? 'corporate' : 'personal',
        },
        body: JSON.stringify({
          title: formTitle.trim() || undefined,
          visualDirection:
            (internalVisualDirection || formCaption || formTitle || '').trim().slice(0, 600) || undefined,
          scriptScenes:
            formCaption.trim() || formCta.trim() || formTitle.trim()
              ? {
                  hook: formTitle.trim().slice(0, 320) || undefined,
                  development: formCaption.trim().slice(0, 500) || undefined,
                  cta: formCta.trim().slice(0, 280) || undefined,
                }
              : undefined,
          format: targetFormat,
          profession: profile.profession || undefined,
          segment: profile.segment || undefined,
          ...refPayload,
        }),
      });

      const startData = (await startRes.json().catch(() => ({}))) as {
        jobId?: string;
        status?: string;
        message?: string;
      };

      if (!startRes.ok || !startData.jobId) {
        throw new Error(
          startData.message ||
            (startRes.status === 403
              ? 'A geração de vídeo com IA está disponível nos planos pagos (Essencial e Vitalício).'
              : 'Não foi possível iniciar a geração do vídeo agora.')
        );
      }

      const jobId = startData.jobId;
      const maxPolls = 45; // até ~3 minutos
      for (let attempt = 0; attempt < maxPolls; attempt++) {
        if (videoPollingCancelledRef.current) return;
        await new Promise((resolve) => setTimeout(resolve, 4000));
        if (videoPollingCancelledRef.current) return;

        const statusRes = await fetchWithAuthRetry(
          `${apiBase}/api/ads/video-status/${encodeURIComponent(jobId)}`,
          { method: 'GET' }
        );
        const statusData = (await statusRes.json().catch(() => ({}))) as {
          status?: 'processing' | 'completed' | 'failed';
          progressMessage?: string;
          videoDownloadPath?: string;
          videoDataUrl?: string;
          message?: string;
        };

        if (!statusRes.ok) {
          throw new Error(statusData.message || 'Falha ao verificar o status do vídeo.');
        }

        if (statusData.status === 'processing') {
          setVideoProgressText(
            statusData.progressMessage || 'Renderizando cenas do vídeo com IA...'
          );
          continue;
        }

        if (statusData.status === 'failed') {
          throw new Error(
            statusData.message || 'Não foi possível concluir a geração do vídeo. Sua cota foi estornada.'
          );
        }

        if (statusData.status === 'completed') {
          if (statusData.videoDownloadPath) {
            setVideoProgressText('Carregando vídeo MP4 para reprodução e download...');
            const fileRes = await fetchWithAuthRetry(`${apiBase}${statusData.videoDownloadPath}`, {
              method: 'GET',
            });
            if (!fileRes.ok) {
              throw new Error('Não foi possível baixar o vídeo temporário gerado.');
            }
            const videoBlob = await fileRes.blob();
            const objUrl = URL.createObjectURL(videoBlob);
            setEphemeralVideoPreview(objUrl);
            showToast('🎬 Vídeo pronto! Clique em "Baixar Vídeo" para salvar no dispositivo.');
          } else if (statusData.videoDataUrl) {
            setEphemeralVideoPreview(statusData.videoDataUrl);
            showToast('🎬 Vídeo pronto! Clique em "Baixar Vídeo" para salvar no dispositivo.');
          } else {
            throw new Error('O vídeo foi concluído sem arquivo de mídia válido.');
          }
          return;
        }
      }

      throw new Error('Tempo limite de espera na tela atingido. Tente novamente em instantes.');
    } catch (err: unknown) {
      if (!videoPollingCancelledRef.current) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Não foi possível gerar o vídeo com IA neste momento.';
        setVideoErrorText(msg);
        showToast(msg, 5000);
      }
    } finally {
      if (!videoPollingCancelledRef.current) {
        setIsGeneratingVideo(false);
        setVideoProgressText('');
      }
    }
  };

  const handleSubmitAd = (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    const cleanTitle = sanitizePlainText(formTitle);
    if (!cleanTitle) {
      showToast('Por favor, informe o nome do anúncio.');
      return;
    }

    setIsSaving(true);

    try {
      const formatLabels: Record<AdItem['format'], string> = {
        '9:16': 'Stories / Reels (Vídeo em pé no celular)',
        '1:1': 'Feed do Instagram / Facebook (Foto quadrada)',
        '16:9': 'Vídeo / YouTube (Deitado)',
      };

      const cleanCaption = sanitizePlainText(formCaption);
      const cleanCta = sanitizePlainText(formCta);
      const mappedVisualDirection = sanitizePlainText(
        internalVisualDirection || cleanCaption.slice(0, 280)
      );

      const adToSave: AdItem = {
        id: editingAd ? editingAd.id : `AD-${Date.now().toString().slice(-4)}`,
        title: cleanTitle,
        format: formFormat,
        objective: formObjective,
        caption: cleanCaption,
        ...(cleanCta
          ? {
              scriptScenes: {
                hook: '',
                development: cleanCaption.slice(0, 400),
                cta: cleanCta,
              },
            }
          : {}),
        ...(mappedVisualDirection ? { visualDirection: mappedVisualDirection } : {}),
        // Salva apenas metadados de texto no histórico/Firestore (mídia fica efêmera para download imediato)
        imageUrl: undefined,
        videoUrl: undefined,
        lastUpdated: new Date().toLocaleDateString('pt-BR'),
        aspectRatioLabel: formatLabels[formFormat],
        status: 'APROVADO',
      };

      // Save to AppStorage (persisted in localStorage with safety fallback)
      const updated = AppStorage.saveAd(scope, adToSave);
      setAds([...updated]);

      // Close modal immediately
      setIsModalOpen(false);
      setIsSaving(false);

      // Provide immediate feedback toast
      showToast(
        editingAd
          ? '✓ Alterações no anúncio salvas com sucesso!'
          : '✓ Novo anúncio adicionado à sua lista com sucesso!'
      );
    } catch (error) {
      if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
        console.error('Falha ao salvar anúncio:', error);
      }
      setIsSaving(false);
      showToast('Não foi possível salvar o anúncio. Tente novamente sem a imagem.', 4500);
    }
  };

  const handleDeleteAd = (adId: string, adTitle: string) => {
    if (window.confirm(`Deseja remover o anúncio "${adTitle}" da sua lista?`)) {
      const updated = AppStorage.deleteAd(scope, adId);
      setAds(updated);
      showToast('✓ Anúncio removido da lista.');
    }
  };

  const filteredAds = ads.filter((ad) => {
    if (activeFormatFilter === 'TODOS') return true;
    return ad.format === activeFormatFilter;
  });

  return (
    <div className="responsive-view-container" style={{ flex: 1, overflowY: 'auto', boxSizing: 'border-box', position: 'relative' }}>
      {/* Toast de Feedback Imediato */}
      {notification && (
        <div
          role="status"
          aria-live="polite"
          className="responsive-toast"
          style={{
            position: 'fixed',
            top: '24px',
            right: '24px',
            backgroundColor: '#1C1E22',
            border: '1px solid #10B981',
            boxShadow: '0 4px 20px rgba(0,0,0,0.6)',
            color: '#D9DEE4',
            padding: '12px 20px',
            borderRadius: '10px',
            fontSize: '14px',
            fontWeight: 500,
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <span style={{ color: '#10B981', fontSize: '18px' }}>✓</span>
          <span>{notification}</span>
        </div>
      )}

      {/* Header Acolhedor */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '16px',
          marginBottom: '28px',
          borderBottom: '1px solid #272C34',
          paddingBottom: '20px',
        }}
      >
        <div>
          <h1 style={{ margin: '0 0 6px 0', fontSize: '26px', fontWeight: 600, color: '#D9DEE4' }}>
            Meus Anúncios e Criativos
          </h1>
          <p style={{ margin: 0, fontSize: '15px', color: '#8A96A3' }}>
            Organize suas ideias de fotos, vídeos e textos para divulgar seu trabalho e atrair mais clientes.
          </p>
        </div>

        <button
          type="button"
          onClick={handleOpenCreateModal}
          style={{
            padding: '12px 22px',
            minHeight: '44px',
            backgroundColor: '#3D5A73',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: '10px',
            fontSize: '15px',
            fontWeight: 600,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: '0 2px 10px rgba(0,0,0,0.3)',
          }}
        >
          <span style={{ fontSize: '18px' }}>+</span>
          <span>Criar Novo Anúncio</span>
        </button>
      </div>

      {/* Filtro simples por formato */}
      <div style={{ display: 'flex', gap: '10px', marginBottom: '24px', overflowX: 'auto', paddingBottom: '6px' }}>
        {[
          { id: 'TODOS', label: 'Todos os Criativos' },
          { id: '9:16', label: '📱 Stories / Reels (Em pé)' },
          { id: '1:1', label: '🖼️ Feed (Quadrado)' },
          { id: '16:9', label: '💻 Vídeos (Deitado)' },
        ].map((tab) => (
          <button
            type="button"
            key={tab.id}
            onClick={() => setActiveFormatFilter(tab.id as 'TODOS' | AdItem['format'])}
            style={{
              padding: '10px 18px',
              minHeight: '40px',
              whiteSpace: 'nowrap',
              borderRadius: '8px',
              border: '1px solid',
              borderColor: activeFormatFilter === tab.id ? '#3D5A73' : '#272C34',
              backgroundColor: activeFormatFilter === tab.id ? '#2C4257' : '#1C1E22',
              color: activeFormatFilter === tab.id ? '#D9DEE4' : '#8A96A3',
              fontSize: '14px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Grid de Cards de Anúncios */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: '20px' }}>
        {filteredAds.length === 0 ? (
          <div
            style={{
              gridColumn: '1 / -1',
              padding: '48px 24px',
              textAlign: 'center',
              backgroundColor: '#1C1E22',
              borderRadius: '16px',
              border: '1px solid #272C34',
              color: '#8A96A3',
            }}
          >
            <span style={{ fontSize: '36px', display: 'block', marginBottom: '12px' }}>📢</span>
            <div style={{ fontSize: '17px', color: '#D9DEE4', fontWeight: 600, marginBottom: '6px' }}>
              Nenhum criativo cadastrado neste formato
            </div>
            <p style={{ margin: 0, fontSize: '14px' }}>
              Clique no botão acima para adicionar uma nova ideia de postagem ou divulgação.
            </p>
          </div>
        ) : (
          filteredAds.map((ad) => (
            <div
              key={ad.id}
              style={{
                backgroundColor: '#1C1E22',
                border: '1px solid #272C34',
                borderRadius: '16px',
                padding: '24px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                transition: 'border-color 0.15s ease',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.borderColor = '#3D5A73')}
              onMouseLeave={(e) => (e.currentTarget.style.borderColor = '#272C34')}
            >
              <div>
                {/* Formato de Mídia */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                  <span
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      padding: '4px 12px',
                      borderRadius: '6px',
                      backgroundColor: '#121417',
                      border: '1px solid #272C34',
                      color: '#D9DEE4',
                    }}
                  >
                    {ad.format === '9:16' ? '📱 Stories / Reels' : ad.format === '1:1' ? '🖼️ Feed Quadrado' : '💻 Vídeo'}
                  </span>

                  <span style={{ fontSize: '12px', color: '#8A96A3' }}>{ad.lastUpdated}</span>
                </div>

                {/* Vídeo gerado se houver */}
                {ad.videoUrl && (
                  <div
                    style={{
                      marginBottom: '16px',
                      borderRadius: '8px',
                      overflow: 'hidden',
                      border: '1px solid #2C4257',
                      backgroundColor: '#0B0D10',
                    }}
                  >
                    <video
                      src={ad.videoUrl}
                      controls
                      playsInline
                      preload="metadata"
                      style={{ width: '100%', maxHeight: '260px', display: 'block', backgroundColor: '#000' }}
                    />
                  </div>
                )}

                {/* Imagem/Arte se houver */}
                {ad.imageUrl && (
                  <div
                    style={{
                      marginBottom: '16px',
                      borderRadius: '8px',
                      overflow: 'hidden',
                      maxHeight: '180px',
                      border: '1px solid #272C34',
                      backgroundColor: '#121417',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <img
                      src={ad.imageUrl}
                      alt={ad.title}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  </div>
                )}

                {/* Título da Ideia */}
                <h3 style={{ margin: '0 0 10px 0', fontSize: '18px', fontWeight: 600, color: '#D9DEE4' }}>
                  {ad.title}
                </h3>

                {/* Ideia da Legenda / Copy */}
                {ad.caption && (
                  <div
                    style={{
                      backgroundColor: '#121417',
                      border: '1px solid #272C34',
                      borderRadius: '8px',
                      padding: '12px 14px',
                      fontSize: '14px',
                      lineHeight: 1.5,
                      color: '#C3CAD2',
                      fontStyle: 'italic',
                    }}
                  >
                    "{ad.caption}"
                  </div>
                )}

                {/* Chamada para ação (CTA) quando salva */}
                {ad.scriptScenes?.cta && (
                  <div
                    style={{
                      marginTop: '10px',
                      backgroundColor: 'rgba(61, 90, 115, 0.14)',
                      border: '1px solid #2C4257',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      fontSize: '12.5px',
                      lineHeight: 1.45,
                      color: '#D9DEE4',
                    }}
                  >
                    <strong style={{ color: '#93C5FD' }}>Chamada para ação:</strong> {ad.scriptScenes.cta}
                  </div>
                )}
              </div>

              {/* Ações Simples */}
              <div
                style={{
                  marginTop: '20px',
                  paddingTop: '16px',
                  borderTop: '1px solid #272C34',
                  display: 'flex',
                  justifyContent: 'flex-end',
                  flexWrap: 'wrap',
                  gap: '8px',
                }}
              >
                {ad.caption && (
                  <button
                    type="button"
                    onClick={() => void handleCopyCaption(ad)}
                    style={{
                      padding: '8px 14px',
                      backgroundColor: copiedAdId === ad.id ? 'rgba(16, 185, 129, 0.16)' : '#121417',
                      border: `1px solid ${copiedAdId === ad.id ? '#10B981' : '#272C34'}`,
                      borderRadius: '6px',
                      color: copiedAdId === ad.id ? '#34D399' : '#D9DEE4',
                      fontSize: '13px',
                      fontWeight: 500,
                      cursor: 'pointer',
                      marginRight: 'auto',
                    }}
                  >
                    {copiedAdId === ad.id ? '✓ Copiado!' : '📋 Copiar Legenda'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleOpenEditModal(ad, 'video')}
                  style={{
                    padding: '8px 12px',
                    backgroundColor: 'rgba(16, 185, 129, 0.12)',
                    border: '1px solid #10B981',
                    borderRadius: '6px',
                    color: '#6EE7B7',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  🎬 Gerar vídeo
                </button>
                {ad.imageUrl && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadMedia(ad.imageUrl!, ad.title, 'jpg')}
                    style={{
                      padding: '8px 12px',
                      backgroundColor: '#121417',
                      border: '1px solid #2C4257',
                      borderRadius: '6px',
                      color: '#93C5FD',
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    ⬇ Baixar Imagem
                  </button>
                )}
                {ad.videoUrl && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadMedia(ad.videoUrl!, ad.title, 'mp4')}
                    style={{
                      padding: '8px 12px',
                      backgroundColor: 'rgba(16, 185, 129, 0.12)',
                      border: '1px solid #10B981',
                      borderRadius: '6px',
                      color: '#6EE7B7',
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    ⬇ Baixar Vídeo
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleOpenEditModal(ad)}
                  style={{
                    padding: '8px 16px',
                    backgroundColor: '#121417',
                    border: '1px solid #3D5A73',
                    borderRadius: '6px',
                    color: '#D9DEE4',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  Editar Ideia
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteAd(ad.id, ad.title)}
                  style={{
                    padding: '8px 14px',
                    backgroundColor: '#1E1417',
                    border: '1px solid #E11D48',
                    borderRadius: '6px',
                    color: '#FDA4AF',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  Excluir
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* ================= MODAL TOTALMENTE CORRIGIDO E FUNCIONAL ================= */}
      {isModalOpen && (
        <div
          onClick={() => !isSaving && !isGeneratingVideo && handleCloseModal()}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            boxSizing: 'border-box',
            zIndex: 2000,
          }}
        >
          <div
            className="ads-studio-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="anuncio-modal-title"
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: '#1C1E22',
              border: '1px solid #3D5A73',
              borderRadius: '16px',
              boxShadow: '0 8px 32px rgba(0,0,0,0.65)',
            }}
          >
            {/* Cabeçalho fixo + Seletor Imagem / Vídeo */}
            <div
              style={{
                flexShrink: 0,
                padding: '16px 24px 14px 24px',
                borderBottom: '1px solid #272C34',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 id="anuncio-modal-title" style={{ margin: 0, fontSize: '20px', fontWeight: 600, color: '#F1F5F9' }}>
                  {editingAd ? 'Editar Anúncio' : 'Nova Ideia de Anúncio'}
                </h2>
                <button
                  type="button"
                  aria-label="Fechar modal"
                  onClick={handleCloseModal}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#9AA6B2',
                    fontSize: '20px',
                    cursor: 'pointer',
                    minWidth: '40px',
                    minHeight: '40px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: '8px',
                  }}
                >
                  ✕
                </button>
              </div>

              {/* Segmented Control: Imagem | Vídeo */}
              <div
                role="tablist"
                aria-label="Tipo de mídia do anúncio"
                style={{
                  display: 'inline-grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '6px',
                  padding: '4px',
                  backgroundColor: '#121417',
                  border: '1px solid #272C34',
                  borderRadius: '10px',
                  width: 'min(100%, 280px)',
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={modalMediaMode === 'image'}
                  onClick={() => handleSwitchMediaMode('image')}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '7px',
                    border: modalMediaMode === 'image' ? '1px solid #60A5FA' : '1px solid transparent',
                    backgroundColor: modalMediaMode === 'image' ? '#2563EB' : 'transparent',
                    color: modalMediaMode === 'image' ? '#FFFFFF' : '#9AA6B2',
                    fontSize: '13.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  🖼️ Imagem
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={modalMediaMode === 'video'}
                  onClick={() => handleSwitchMediaMode('video')}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '7px',
                    border: modalMediaMode === 'video' ? '1px solid #34D399' : '1px solid transparent',
                    backgroundColor: modalMediaMode === 'video' ? '#059669' : 'transparent',
                    color: modalMediaMode === 'video' ? '#FFFFFF' : '#9AA6B2',
                    fontSize: '13.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  🎬 Vídeo
                </button>
              </div>
            </div>

            <form
              onSubmit={handleSubmitAd}
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: '1 1 auto',
                minHeight: 0,
                overflow: 'hidden',
              }}
            >
              {/* Miolo rolável em 2 colunas no desktop e 1 no mobile */}
              <div className="ads-studio-scroll-body" style={{ padding: '20px 24px' }}>
                <div className="ads-studio-columns">
                  {/* COLUNA ESQUERDA: Nome, Sugerir ideia, Onde vai postar / Objetivo e Descreva */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div>
                      <label style={simpleLabelStyle}>
                        Nome do anúncio <span style={{ color: '#E11D48' }}>*</span>
                      </label>
                      <input
                        type="text"
                        required
                        autoFocus
                        value={formTitle}
                        onChange={(e) => setFormTitle(e.target.value)}
                        placeholder="Ex: Promoção Especial de Fim de Ano"
                        style={simpleInputStyle}
                      />
                      <button
                        type="button"
                        disabled={isGeneratingIdea}
                        onClick={() => void handleGenerateIdeaWithAi()}
                        style={{
                          marginTop: '8px',
                          backgroundColor: isGeneratingIdea ? 'rgba(61, 90, 115, 0.45)' : 'rgba(61, 90, 115, 0.25)',
                          border: '1px dashed #3D5A73',
                          color: '#93C5FD',
                          padding: '7px 12px',
                          borderRadius: '6px',
                          fontSize: '12px',
                          fontWeight: 500,
                          cursor: isGeneratingIdea ? 'wait' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          transition: 'all 0.15s ease',
                          opacity: isGeneratingIdea ? 0.8 : 1,
                        }}
                      >
                        <span>
                          {isGeneratingIdea
                            ? '⏳ Gerando ideia com IA...'
                            : '✨ Sugerir ideia'}
                        </span>
                      </button>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
                      <div>
                        <label style={simpleLabelStyle}>Onde vai postar?</label>
                        <select
                          value={formFormat}
                          onChange={(e) => setFormFormat(e.target.value as AdItem['format'])}
                          style={simpleInputStyle}
                        >
                          <option value="9:16">📱 Stories / Reels (9:16)</option>
                          <option value="1:1">🖼️ Feed / Post (1:1)</option>
                          <option value="16:9">💻 Vídeo / YouTube (16:9)</option>
                        </select>
                      </div>
                      <div>
                        <label style={simpleLabelStyle}>Objetivo</label>
                        <select
                          value={formObjective}
                          onChange={(e) => setFormObjective(e.target.value as 'organic' | 'paid')}
                          style={simpleInputStyle}
                        >
                          <option value="organic">📣 Orgânico / Conteúdo</option>
                          <option value="paid">🎯 Anúncio Pago</option>
                        </select>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                      <label style={simpleLabelStyle}>Descreva</label>
                      <textarea
                        rows={7}
                        value={formCaption}
                        onChange={(e) => setFormCaption(e.target.value)}
                        placeholder="Escreva a ideia, legenda ou roteiro livre da sua postagem..."
                        style={{ ...simpleInputStyle, resize: 'vertical', minHeight: '160px', lineHeight: 1.5 }}
                      />
                    </div>
                  </div>

                  {/* COLUNA DIREITA: Chamada para ação e Imagem (opcional) */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div>
                      <label style={simpleLabelStyle}>Chamada para ação</label>
                      <textarea
                        rows={2}
                        value={formCta}
                        onChange={(e) => setFormCta(e.target.value)}
                        placeholder="Ex: Me chama no WhatsApp agora para ver as opções e reservar sua data."
                        style={{ ...simpleInputStyle, resize: 'vertical', lineHeight: 1.45 }}
                      />
                    </div>

                    {modalMediaMode === 'image' ? (
                      <div>
                        <label style={simpleLabelStyle}>Imagem (opcional)</label>
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '1fr 1fr',
                            gap: '10px',
                          }}
                        >
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '8px',
                              padding: '11px 10px',
                              backgroundColor: '#121417',
                              border: '1px dashed #3D5A73',
                              borderRadius: '8px',
                              color: '#D9DEE4',
                              fontSize: '13px',
                              cursor: isCompressingImage || isGeneratingImage ? 'wait' : 'pointer',
                              opacity: isCompressingImage || isGeneratingImage ? 0.75 : 1,
                            }}
                          >
                            <span>📷</span>
                            <span>
                              {isCompressingImage
                                ? 'Otimizando...'
                                : formImagePreview
                                ? 'Trocar foto'
                                : 'Escolher foto'}
                            </span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              style={{ display: 'none' }}
                              disabled={isCompressingImage || isGeneratingImage}
                              onChange={handleImageUpload}
                            />
                          </label>

                          <button
                            type="button"
                            disabled={isGeneratingImage || isCompressingImage}
                            onClick={() => void handleGenerateImageWithAi()}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '8px',
                              padding: '11px 10px',
                              backgroundColor: isGeneratingImage
                                ? 'rgba(37, 99, 235, 0.35)'
                                : 'rgba(37, 99, 235, 0.18)',
                              border: '1px solid #3B82F6',
                              borderRadius: '8px',
                              color: '#BFDBFE',
                              fontSize: '13px',
                              fontWeight: 600,
                              cursor: isGeneratingImage || isCompressingImage ? 'wait' : 'pointer',
                              opacity: isGeneratingImage || isCompressingImage ? 0.8 : 1,
                            }}
                          >
                            <span>{isGeneratingImage ? '⏳' : formImagePreview && useReferenceImage ? '🔄' : '🎨'}</span>
                            <span>
                              {isGeneratingImage
                                ? 'Gerando arte...'
                                : formImagePreview && useReferenceImage
                                ? 'Refazer / Variar com IA'
                                : 'Gerar arte com IA'}
                            </span>
                          </button>
                        </div>

                        {formImagePreview && (
                          <div
                            style={{
                              marginTop: '12px',
                              padding: '10px',
                              backgroundColor: '#121417',
                              border: '1px solid #272C34',
                              borderRadius: '8px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '8px',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                              <img
                                src={formImagePreview}
                                alt="Prévia da arte"
                                style={{ width: '56px', height: '56px', objectFit: 'cover', borderRadius: '6px' }}
                              />
                              <span style={{ fontSize: '13px', color: '#10B981' }}>
                                ✓ Arte pronta na sessão para download
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginLeft: 'auto' }}>
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadMedia(formImagePreview, formTitle || 'arte', 'jpg')}
                                  style={{
                                    background: 'none',
                                    border: '1px solid #2C4257',
                                    color: '#93C5FD',
                                    padding: '4px 10px',
                                    borderRadius: '6px',
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                  }}
                                >
                                  ⬇ Baixar imagem
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFormImagePreview(null)}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    color: '#FDA4AF',
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                  }}
                                >
                                  Remover
                                </button>
                              </div>
                            </div>
                            <label
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                fontSize: '12.5px',
                                color: '#CBD5E1',
                                cursor: 'pointer',
                                paddingTop: '4px',
                                borderTop: '1px solid #1E242B',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={useReferenceImage}
                                onChange={(e) => setUseReferenceImage(e.target.checked)}
                                style={{ accentColor: '#2563EB', cursor: 'pointer' }}
                              />
                              <span>Usar esta imagem como referência ao clicar em "Refazer / Variar com IA"</span>
                            </label>
                          </div>
                        )}

                        <p
                          style={{
                            margin: '10px 0 0 0',
                            fontSize: '12px',
                            lineHeight: 1.45,
                            color: '#8A96A3',
                          }}
                        >
                          ℹ️ A mídia (imagem ou vídeo) fica disponível nesta sessão para visualização e download imediato no seu dispositivo. Ao salvar, guardamos o nome, descrição e chamada para ação no seu histórico.
                        </p>
                      </div>
                    ) : (
                      <div>
                        <label style={simpleLabelStyle}>Vídeo (opcional)</label>
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '1fr 1fr',
                            gap: '10px',
                          }}
                        >
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '8px',
                              padding: '11px 10px',
                              backgroundColor: '#121417',
                              border: '1px dashed #3D5A73',
                              borderRadius: '8px',
                              color: '#D9DEE4',
                              fontSize: '13px',
                              cursor: isCompressingImage || isGeneratingVideo ? 'wait' : 'pointer',
                              opacity: isCompressingImage || isGeneratingVideo ? 0.75 : 1,
                            }}
                          >
                            <span>📷</span>
                            <span>
                              {isCompressingImage
                                ? 'Otimizando...'
                                : formImagePreview
                                ? 'Trocar foto base'
                                : 'Escolher foto base'}
                            </span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              style={{ display: 'none' }}
                              disabled={isCompressingImage || isGeneratingVideo}
                              onChange={handleImageUpload}
                            />
                          </label>

                          <button
                            type="button"
                            disabled={isGeneratingVideo || isCompressingImage}
                            onClick={() => void handleGenerateVideoWithAi()}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '8px',
                              padding: '11px 10px',
                              backgroundColor: isGeneratingVideo
                                ? 'rgba(5, 150, 105, 0.35)'
                                : 'rgba(5, 150, 105, 0.2)',
                              border: '1px solid #10B981',
                              borderRadius: '8px',
                              color: '#A7F3D0',
                              fontSize: '13px',
                              fontWeight: 600,
                              cursor: isGeneratingVideo || isCompressingImage ? 'wait' : 'pointer',
                              opacity: isGeneratingVideo || isCompressingImage ? 0.8 : 1,
                            }}
                          >
                            <span>{isGeneratingVideo ? '⏳' : '🎬'}</span>
                            <span>{isGeneratingVideo ? 'Gerando vídeo...' : 'Gerar vídeo com IA'}</span>
                          </button>
                        </div>

                        {formImagePreview && (
                          <div
                            style={{
                              marginTop: '10px',
                              padding: '8px 10px',
                              backgroundColor: '#121417',
                              border: '1px solid #272C34',
                              borderRadius: '8px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '10px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <img
                              src={formImagePreview}
                              alt="Foto base"
                              style={{ width: '42px', height: '42px', objectFit: 'cover', borderRadius: '6px' }}
                            />
                            <label
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                fontSize: '12px',
                                color: '#CBD5E1',
                                cursor: 'pointer',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={useReferenceImage}
                                onChange={(e) => setUseReferenceImage(e.target.checked)}
                                style={{ accentColor: '#10B981', cursor: 'pointer' }}
                              />
                              <span>Animar esta foto base</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => setFormImagePreview(null)}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#FDA4AF',
                                fontSize: '12px',
                                cursor: 'pointer',
                                marginLeft: 'auto',
                              }}
                            >
                              Remover
                            </button>
                          </div>
                        )}

                        {isGeneratingVideo && (
                          <div
                            style={{
                              marginTop: '12px',
                              padding: '12px',
                              backgroundColor: 'rgba(16, 185, 129, 0.1)',
                              border: '1px solid #10B981',
                              borderRadius: '8px',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: '10px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span style={{ fontSize: '12.5px', color: '#A7F3D0' }}>
                              ⏳ {videoProgressText || 'Renderizando vídeo com IA...'}
                            </span>
                            <button
                              type="button"
                              onClick={handleCancelVideoWait}
                              style={{
                                background: 'none',
                                border: '1px solid rgba(253, 164, 175, 0.5)',
                                color: '#FDA4AF',
                                padding: '4px 10px',
                                borderRadius: '6px',
                                fontSize: '12px',
                                cursor: 'pointer',
                              }}
                            >
                              Cancelar espera
                            </button>
                          </div>
                        )}

                        {!isGeneratingVideo && videoErrorText && (
                          <div
                            style={{
                              marginTop: '10px',
                              padding: '10px 12px',
                              backgroundColor: 'rgba(225, 29, 72, 0.1)',
                              border: '1px solid #E11D48',
                              borderRadius: '8px',
                              color: '#FDA4AF',
                              fontSize: '12.5px',
                              lineHeight: 1.45,
                            }}
                          >
                            {videoErrorText}
                          </div>
                        )}

                        {formVideoPreview && (
                          <div
                            style={{
                              marginTop: '12px',
                              padding: '10px',
                              backgroundColor: '#121417',
                              border: '1px solid #2C4257',
                              borderRadius: '8px',
                            }}
                          >
                            <video
                              src={formVideoPreview}
                              controls
                              playsInline
                              style={{ width: '100%', maxHeight: '220px', borderRadius: '6px', backgroundColor: '#000' }}
                            />
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginTop: '8px' }}>
                              <span style={{ fontSize: '12.5px', color: '#10B981' }}>
                                ✓ Vídeo MP4 pronto na sessão
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadMedia(formVideoPreview, formTitle || 'video', 'mp4')}
                                  style={{
                                    background: 'none',
                                    border: '1px solid #10B981',
                                    color: '#6EE7B7',
                                    padding: '4px 10px',
                                    borderRadius: '6px',
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                  }}
                                >
                                  ⬇ Baixar vídeo
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEphemeralVideoPreview(null)}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    color: '#FDA4AF',
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                  }}
                                >
                                  Remover
                                </button>
                              </div>
                            </div>
                          </div>
                        )}

                        <p
                          style={{
                            margin: '10px 0 0 0',
                            fontSize: '12px',
                            lineHeight: 1.45,
                            color: '#8A96A3',
                          }}
                        >
                          ℹ️ A mídia (imagem ou vídeo) fica disponível nesta sessão para visualização e download imediato no seu dispositivo. Ao salvar, guardamos o nome, descrição e chamada para ação no seu histórico.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Rodapé fixo fora da área de rolagem */}
              <div
                style={{
                  flexShrink: 0,
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: '12px',
                  padding: '16px 24px',
                  borderTop: '1px solid #272C34',
                  backgroundColor: '#191B1F',
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  onClick={handleCloseModal}
                  style={{
                    padding: '11px 20px',
                    minHeight: '44px',
                    backgroundColor: 'transparent',
                    border: '1px solid #334155',
                    color: '#CBD5E1',
                    borderRadius: '8px',
                    fontSize: '15px',
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSaving || isCompressingImage || isGeneratingImage || isGeneratingVideo}
                  style={{
                    padding: '11px 24px',
                    minHeight: '44px',
                    backgroundColor: isSaving ? '#1D4ED8' : '#2563EB',
                    border: '1px solid #60A5FA',
                    color: '#FFFFFF',
                    borderRadius: '8px',
                    fontSize: '15px',
                    fontWeight: 600,
                    cursor: isSaving ? 'wait' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 10px rgba(37, 99, 235, 0.35)',
                  }}
                >
                  <span>{isSaving ? 'Salvando...' : 'Salvar anúncio'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

const simpleLabelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '14px',
  fontWeight: 500,
  color: '#D9DEE4',
  marginBottom: '8px',
};

const simpleInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '12px 14px',
  backgroundColor: '#121417',
  border: '1px solid #272C34',
  borderRadius: '8px',
  color: '#D9DEE4',
  fontSize: '14px',
  outline: 'none',
  boxSizing: 'border-box',
};
