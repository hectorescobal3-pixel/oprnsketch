export function getFirestoreProjectId(): string | null {
  const raw =
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT_ID ||
    '';
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function getFirestoreDocumentsBaseUrl(projectId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/(default)/documents`;
}

export function buildFirestoreDocumentUrl(
  projectId: string,
  documentPath: string,
  queryParams?: URLSearchParams | string
): string {
  const cleanPath = documentPath.replace(/^\/+/, '');
  const base = `${getFirestoreDocumentsBaseUrl(projectId)}/${cleanPath}`;
  if (!queryParams) return base;
  const qs = typeof queryParams === 'string' ? queryParams.replace(/^\?/, '') : queryParams.toString();
  return qs ? `${base}?${qs}` : base;
}

export function buildFirestoreRunQueryUrl(projectId: string): string {
  return `${getFirestoreDocumentsBaseUrl(projectId)}:runQuery`;
}
