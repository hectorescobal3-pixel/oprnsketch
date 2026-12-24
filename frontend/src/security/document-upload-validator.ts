export const MAX_DOCUMENT_IMPORT_BYTES = 5 * 1024 * 1024;

export const DOCUMENT_IMPORT_ACCEPT =
  '.jpg,.jpeg,.png,.webp,.pdf,.txt,.csv,.xlsx,.docx,image/jpeg,image/png,image/webp,application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const DOC_ONLY_IMPORT_ACCEPT =
  '.pdf,.txt,.csv,.xlsx,.docx,application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const BLOCKED_EXTENSIONS = new Set([
  'svg',
  'html',
  'htm',
  'js',
  'mjs',
  'cjs',
  'exe',
  'bat',
  'cmd',
  'ps1',
  'sh',
  'vbs',
  'dll',
]);

export function resolveSupportedImportMime(
  file: Pick<File, 'name' | 'type' | 'size'>,
  options?: { skipSizeCheck?: boolean }
): { ok: true; mimeType: string } | { ok: false; reason: string } {
  if (!file || file.size <= 0) {
    return { ok: false, reason: 'O arquivo selecionado está vazio.' };
  }
  if (!options?.skipSizeCheck && file.size > MAX_DOCUMENT_IMPORT_BYTES) {
    return { ok: false, reason: 'Arquivo muito grande. O limite máximo é de 5 MB.' };
  }

  const ext = file.name.split('.').pop()?.toLowerCase().trim() || '';
  const rawType = String(file.type || '').toLowerCase().trim();

  if (
    BLOCKED_EXTENSIONS.has(ext) ||
    rawType === 'image/svg+xml' ||
    rawType.includes('html') ||
    rawType.includes('javascript')
  ) {
    return {
      ok: false,
      reason:
        'Formato bloqueado por segurança. Envie JPG, PNG, WEBP, PDF, TXT, CSV, XLSX ou DOCX.',
    };
  }

  if (ext === 'xls') {
    return {
      ok: false,
      reason:
        'Formato .xls legado não é aceito por segurança. Salve a planilha como .xlsx ou .csv e tente novamente.',
    };
  }

  if ((rawType === 'application/csv' || rawType === 'application/vnd.ms-excel') && ext === 'csv') {
    return { ok: true, mimeType: 'text/csv' };
  }

  if (ALLOWED_MIMES.has(rawType)) {
    return { ok: true, mimeType: rawType };
  }

  if (ext && EXT_TO_MIME[ext]) {
    return { ok: true, mimeType: EXT_TO_MIME[ext] };
  }

  return {
    ok: false,
    reason: 'Formato não suportado. Use JPG, PNG, WEBP, PDF, TXT, CSV, XLSX ou DOCX.',
  };
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo selecionado.'));
    reader.readAsDataURL(file);
  });
}

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.floor((b64.length * 3) / 4);
}

export async function compressRasterImageDataUrl(
  file: File,
  sourceMime: string,
  maxDimension = 1600,
  quality = 0.82
): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number; compressed: boolean }> {
  const shouldAttemptCompression =
    file.size > 1.2 * 1024 * 1024 && typeof document !== 'undefined' && typeof URL !== 'undefined';

  if (!shouldAttemptCompression) {
    const dataUrl = await readFileAsDataUrl(file);
    return { dataUrl, mimeType: sourceMime, sizeBytes: file.size, compressed: false };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('IMAGE_LOAD_ERROR'));
      el.src = objectUrl;
    });

    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (width > maxDimension || height > maxDimension) {
      if (width >= height) {
        height = Math.max(1, Math.round((height * maxDimension) / width));
        width = maxDimension;
      } else {
        width = Math.max(1, Math.round((width * maxDimension) / height));
        height = maxDimension;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const fallbackUrl = await readFileAsDataUrl(file);
      return { dataUrl: fallbackUrl, mimeType: sourceMime, sizeBytes: file.size, compressed: false };
    }
    ctx.drawImage(img, 0, 0, width, height);

    const targetMime = sourceMime === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const compressedUrl = canvas.toDataURL(targetMime, quality);
    const compressedBytes = estimateDataUrlBytes(compressedUrl);
    if (compressedBytes > 0 && compressedBytes < file.size) {
      return {
        dataUrl: compressedUrl,
        mimeType: targetMime,
        sizeBytes: compressedBytes,
        compressed: true,
      };
    }
    const rawUrl = await readFileAsDataUrl(file);
    return { dataUrl: rawUrl, mimeType: sourceMime, sizeBytes: file.size, compressed: false };
  } catch {
    const rawUrl = await readFileAsDataUrl(file);
    return { dataUrl: rawUrl, mimeType: sourceMime, sizeBytes: file.size, compressed: false };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function prepareDocumentOrImageForUpload(
  file: File
): Promise<
  | { ok: true; mimeType: string; base64Data: string; sizeBytes: number; compressed: boolean }
  | { ok: false; reason: string }
> {
  const preCheck = resolveSupportedImportMime(file, { skipSizeCheck: true });
  if (!preCheck.ok) {
    return preCheck;
  }

  const isRasterImage =
    preCheck.mimeType === 'image/jpeg' ||
    preCheck.mimeType === 'image/png' ||
    preCheck.mimeType === 'image/webp';

  if (isRasterImage) {
    const result = await compressRasterImageDataUrl(file, preCheck.mimeType, 1600, 0.82);
    if (result.sizeBytes > MAX_DOCUMENT_IMPORT_BYTES) {
      return {
        ok: false,
        reason: 'Imagem muito grande mesmo após compressão automática. O limite máximo é de 5 MB.',
      };
    }
    return {
      ok: true,
      mimeType: result.mimeType,
      base64Data: result.dataUrl,
      sizeBytes: result.sizeBytes,
      compressed: result.compressed,
    };
  }

  if (file.size > MAX_DOCUMENT_IMPORT_BYTES) {
    return { ok: false, reason: 'Arquivo muito grande. O limite máximo é de 5 MB.' };
  }

  const dataUrl = await readFileAsDataUrl(file);
  return {
    ok: true,
    mimeType: preCheck.mimeType,
    base64Data: dataUrl,
    sizeBytes: file.size,
    compressed: false,
  };
}
