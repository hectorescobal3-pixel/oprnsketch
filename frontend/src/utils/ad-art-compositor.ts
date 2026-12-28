export type AdArtFormat = '9:16' | '1:1' | '16:9';

export interface ComposeAdArtInput {
  baseImageDataUrl: string;
  format: AdArtFormat;
  title?: string;
  caption?: string;
  cta?: string;
}

export interface ComposedAdArtResult {
  withTextDataUrl: string;
  bgOnlyDataUrl: string;
}

const CANVAS_PRESETS: Record<
  AdArtFormat,
  {
    width: number;
    height: number;
    padX: number;
    padBottom: number;
    maxTextWidth: number;
    titleSize: number;
    subtitleSize: number;
    ctaSize: number;
    maxTitleLines: number;
    maxSubtitleLines: number;
    accentWidth: number;
    accentHeight: number;
    ctaPadX: number;
    ctaPadY: number;
  }
> = {
  '1:1': {
    width: 1080,
    height: 1080,
    padX: 78,
    padBottom: 82,
    maxTextWidth: 924,
    titleSize: 56,
    subtitleSize: 30,
    ctaSize: 28,
    maxTitleLines: 3,
    maxSubtitleLines: 2,
    accentWidth: 74,
    accentHeight: 6,
    ctaPadX: 34,
    ctaPadY: 18,
  },
  '9:16': {
    width: 1080,
    height: 1920,
    padX: 84,
    padBottom: 185,
    maxTextWidth: 912,
    titleSize: 66,
    subtitleSize: 34,
    ctaSize: 31,
    maxTitleLines: 3,
    maxSubtitleLines: 2,
    accentWidth: 84,
    accentHeight: 7,
    ctaPadX: 38,
    ctaPadY: 22,
  },
  '16:9': {
    width: 1920,
    height: 1080,
    padX: 112,
    padBottom: 86,
    maxTextWidth: 1180,
    titleSize: 64,
    subtitleSize: 32,
    ctaSize: 29,
    maxTitleLines: 2,
    maxSubtitleLines: 2,
    accentWidth: 84,
    accentHeight: 6,
    ctaPadX: 36,
    ctaPadY: 18,
  },
};

const FONT_FAMILY = "'Inter', 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, sans-serif";

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Falha ao carregar imagem gerada no canvas.'));
    img.src = src;
  });
}

function drawCroppedBackground(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  canvasW: number,
  canvasH: number
): void {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  // Recorta os ~8% inferiores para eliminar marca d'água no canto inferior direito
  const usableSrcH = Math.max(1, Math.floor(srcH * 0.92));

  const targetRatio = canvasW / canvasH;
  const usableRatio = srcW / usableSrcH;

  let cropW = srcW;
  let cropH = usableSrcH;
  let sx = 0;
  let sy = 0;

  if (usableRatio > targetRatio) {
    // Imagem proporcionalmente mais larga: corta nas laterais
    cropW = Math.floor(usableSrcH * targetRatio);
    sx = Math.max(0, Math.floor((srcW - cropW) / 2));
  } else {
    // Imagem proporcionalmente mais alta: corta verticalmente com leve foco superior
    cropH = Math.floor(srcW / targetRatio);
    sy = Math.max(0, Math.floor((usableSrcH - cropH) * 0.3));
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, canvasW, canvasH);
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const words = cleaned.split(' ');
  const lines: string[] = [];
  let currentLine = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = currentLine ? `${currentLine} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      currentLine = candidate;
    } else if (!currentLine) {
      // Palavra única maior que a largura máxima: trunca com reticências
      let trimmed = word;
      while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
        trimmed = trimmed.slice(0, -1);
      }
      lines.push(`${trimmed}…`);
      if (lines.length >= maxLines) return lines;
    } else {
      lines.push(currentLine);
      if (lines.length >= maxLines) {
        let last = lines[lines.length - 1];
        while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
          last = last.slice(0, -1).trimEnd();
        }
        lines[lines.length - 1] = `${last}…`;
        return lines;
      }
      currentLine = word;
    }
  }

  if (currentLine && lines.length < maxLines) {
    lines.push(currentLine);
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function buildShortSupportLine(caption?: string, title?: string): string {
  if (!caption) return '';
  // Remove hashtags e emojis excessivos, pega a primeira frase objetiva
  const normalized = caption
    .replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';

  const firstSentence = normalized.split(/(?<=[.!?])\s+/)[0] || normalized;
  const cleanTitle = (title || '').trim().toLowerCase();
  if (cleanTitle && firstSentence.trim().toLowerCase() === cleanTitle) {
    const rest = normalized.slice(firstSentence.length).trim();
    return rest.slice(0, 110);
  }
  return firstSentence.slice(0, 115);
}

function buildShortCtaLabel(cta?: string): string {
  const cleaned = (cta || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Fale com a gente agora';
  if (cleaned.length <= 42) return cleaned;
  const cut = cleaned.slice(0, 42);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 18 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

/**
 * Monta no navegador (HTML5 Canvas) duas versões da arte:
 * - `bgOnlyDataUrl`: fundo recortado (~8% inferior removido para eliminar marca d'água)
 * - `withTextDataUrl`: arte final com degradê escuro (scrim), título, linha de apoio e selo de CTA
 */
export async function composeAdArtVariants(
  input: ComposeAdArtInput
): Promise<ComposedAdArtResult> {
  const preset = CANVAS_PRESETS[input.format] || CANVAS_PRESETS['9:16'];
  const img = await loadHtmlImage(input.baseImageDataUrl);

  // 1) Renderiza versão "Só fundo" (com crop limpo)
  const bgCanvas = document.createElement('canvas');
  bgCanvas.width = preset.width;
  bgCanvas.height = preset.height;
  const bgCtx = bgCanvas.getContext('2d');
  if (!bgCtx) {
    throw new Error('Contexto 2D indisponível no navegador.');
  }
  drawCroppedBackground(bgCtx, img, preset.width, preset.height);
  const bgOnlyDataUrl = bgCanvas.toDataURL('image/jpeg', 0.92);

  // 2) Renderiza versão "Com texto" sobre o mesmo fundo recortado
  const artCanvas = document.createElement('canvas');
  artCanvas.width = preset.width;
  artCanvas.height = preset.height;
  const ctx = artCanvas.getContext('2d');
  if (!ctx) {
    return { withTextDataUrl: bgOnlyDataUrl, bgOnlyDataUrl };
  }
  ctx.drawImage(bgCanvas, 0, 0);

  // Degradê superior suave (polimento visual)
  const topGrad = ctx.createLinearGradient(0, 0, 0, preset.height * 0.24);
  topGrad.addColorStop(0, 'rgba(9, 11, 15, 0.34)');
  topGrad.addColorStop(1, 'rgba(9, 11, 15, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, preset.width, preset.height * 0.24);

  // Degradê inferior (scrim de alto contraste para tipografia)
  const scrimStartY = preset.height * 0.36;
  const bottomGrad = ctx.createLinearGradient(0, scrimStartY, 0, preset.height);
  bottomGrad.addColorStop(0, 'rgba(8, 10, 14, 0)');
  bottomGrad.addColorStop(0.45, 'rgba(8, 10, 14, 0.56)');
  bottomGrad.addColorStop(0.78, 'rgba(8, 10, 14, 0.84)');
  bottomGrad.addColorStop(1, 'rgba(8, 10, 14, 0.94)');
  ctx.fillStyle = bottomGrad;
  ctx.fillRect(0, scrimStartY, preset.width, preset.height - scrimStartY);

  const safeTitle = (input.title || '').replace(/\s+/g, ' ').trim();
  const supportLine = buildShortSupportLine(input.caption, safeTitle);
  const ctaLabel = buildShortCtaLabel(input.cta);

  // Calcula blocos de texto de baixo para cima para nunca sobrepor
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  // Mede CTA
  ctx.font = `700 ${preset.ctaSize}px ${FONT_FAMILY}`;
  const ctaMaxInnerW = preset.maxTextWidth - preset.ctaPadX * 2;
  let renderedCtaText = ctaLabel;
  while (renderedCtaText.length > 8 && ctx.measureText(renderedCtaText).width > ctaMaxInnerW) {
    renderedCtaText = `${renderedCtaText.slice(0, -2).trimEnd()}…`;
  }
  const ctaTextW = ctx.measureText(renderedCtaText).width;
  const ctaBoxW = Math.min(preset.maxTextWidth, ctaTextW + preset.ctaPadX * 2);
  const ctaBoxH = preset.ctaSize + preset.ctaPadY * 2;

  // Mede subtítulo
  ctx.font = `500 ${preset.subtitleSize}px ${FONT_FAMILY}`;
  const subtitleLineHeight = Math.round(preset.subtitleSize * 1.32);
  const subtitleLines = supportLine
    ? wrapCanvasText(ctx, supportLine, preset.maxTextWidth, preset.maxSubtitleLines)
    : [];
  const subtitleBlockH = subtitleLines.length * subtitleLineHeight;

  // Mede título
  ctx.font = `800 ${preset.titleSize}px ${FONT_FAMILY}`;
  const titleLineHeight = Math.round(preset.titleSize * 1.15);
  const titleLines = safeTitle
    ? wrapCanvasText(ctx, safeTitle, preset.maxTextWidth, preset.maxTitleLines)
    : [];
  const titleBlockH = titleLines.length * titleLineHeight;

  const gapCta = 32;
  const gapSubtitle = subtitleLines.length > 0 ? 22 : 0;
  const gapAccent = 24;

  let cursorY = preset.height - preset.padBottom;

  // 2.1 Desenha selo/botão de CTA
  const ctaY = cursorY - ctaBoxH;
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  drawRoundedRect(ctx, preset.padX, ctaY, ctaBoxW, ctaBoxH, 16);
  ctx.fillStyle = '#2563EB';
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRect(ctx, preset.padX, ctaY, ctaBoxW, ctaBoxH, 16);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(147, 197, 253, 0.65)';
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.font = `700 ${preset.ctaSize}px ${FONT_FAMILY}`;
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.fillText(renderedCtaText, preset.padX + preset.ctaPadX, ctaY + ctaBoxH / 2 + 1);
  ctx.restore();

  cursorY = ctaY - gapCta;

  // 2.2 Desenha linha curta de apoio
  if (subtitleLines.length > 0) {
    const subY = cursorY - subtitleBlockH;
    ctx.save();
    ctx.font = `500 ${preset.subtitleSize}px ${FONT_FAMILY}`;
    ctx.fillStyle = '#E2E8F0';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 2;
    subtitleLines.forEach((line, idx) => {
      ctx.fillText(line, preset.padX, subY + idx * subtitleLineHeight);
    });
    ctx.restore();
    cursorY = subY - gapSubtitle;
  }

  // 2.3 Desenha título em destaque
  if (titleLines.length > 0) {
    const titleY = cursorY - titleBlockH;
    ctx.save();
    ctx.font = `800 ${preset.titleSize}px ${FONT_FAMILY}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, preset.padX, titleY + idx * titleLineHeight);
    });
    ctx.restore();
    cursorY = titleY - gapAccent;
  }

  // 2.4 Barra de destaque discreta acima do título
  if (titleLines.length > 0 || subtitleLines.length > 0) {
    const barY = cursorY - preset.accentHeight;
    ctx.save();
    drawRoundedRect(ctx, preset.padX, barY, preset.accentWidth, preset.accentHeight, 4);
    ctx.fillStyle = '#3B82F6';
    ctx.fill();
    ctx.restore();
  }

  const withTextDataUrl = artCanvas.toDataURL('image/jpeg', 0.92);
  return { withTextDataUrl, bgOnlyDataUrl };
}

export interface ReadyPromptInput {
  title?: string;
  caption?: string;
  cta?: string;
  format: AdArtFormat;
  specialty?: string;
}

function summarizeBriefForPrompt(caption?: string): string {
  if (!caption) return '';
  const cleaned = caption
    .replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 220);
}

/**
 * Gera um prompt pronto e otimizado para colar em IAs de imagem (Google Gemini, etc.).
 */
export function buildReadyImagePrompt(input: ReadyPromptInput): string {
  const formatDesc =
    input.format === '1:1'
      ? 'formato quadrado 1:1 (Feed)'
      : input.format === '16:9'
      ? 'formato horizontal 16:9 (Widescreen/YouTube)'
      : 'formato vertical 9:16 (Stories/Reels)';
  const title = (input.title || 'Anúncio comercial').trim();
  const summary = summarizeBriefForPrompt(input.caption);
  const niche = (input.specialty || 'negócio local').trim();

  return [
    `Crie uma fotografia comercial realista em ${formatDesc} para divulgar "${title}" no segmento de ${niche}.`,
    summary ? `Contexto visual da oferta: ${summary}.` : '',
    `Estilo: fotografia publicitária moderna de alta nitidez, iluminação natural e de estúdio equilibrada, composição limpa e minimalista com área mais escura/livre na parte inferior para aplicar texto depois.`,
    `Importante: NÃO coloque nenhum texto escrito, letras, números, logotipos ou marcas d'água na imagem.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Gera um prompt pronto e otimizado para colar em IAs de vídeo curto (Reels/Stories/Shorts).
 */
export function buildReadyVideoPrompt(input: ReadyPromptInput): string {
  const formatDesc =
    input.format === '1:1'
      ? 'formato quadrado 1:1, duração curta de 6 a 8 segundos'
      : input.format === '16:9'
      ? 'formato horizontal 16:9 cinematográfico, duração de 8 a 10 segundos'
      : 'formato vertical 9:16 para Reels/Stories, duração curta de 6 a 8 segundos';
  const title = (input.title || 'Anúncio comercial').trim();
  const summary = summarizeBriefForPrompt(input.caption);
  const cta = (input.cta || '').trim();
  const niche = (input.specialty || 'negócio local').trim();

  return [
    `Crie um vídeo comercial curto em ${formatDesc} para promover "${title}" (${niche}).`,
    summary ? `Cena principal inspirada em: ${summary}.` : '',
    `Movimento de câmera: aproximação suave (push-in cinematográfico) com foco nítido no elemento principal, transições fluidas, iluminação comercial moderna e clima visual envolvente que transmita confiança.`,
    cta ? `Clima de encerramento alinhado à chamada: "${cta}".` : '',
    `Evite textos distorcidos na tela e marcas d'água.`,
  ]
    .filter(Boolean)
    .join(' ');
}

