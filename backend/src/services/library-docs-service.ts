import crypto from 'crypto';
import { createFirestoreGoogleAuth } from '../security/google-auth-helper';
import { getFirestoreDocumentsBaseUrl, getFirestoreProjectId } from '../security/firestore-rest-client';
import { fetchWithTimeout } from '../security/fetch-with-timeout';
import { logNonFatalError } from '../security/safe-log';

export type LibraryDocScope = 'individual' | 'empresa';
export type LibraryDocCategory = 'contrato' | 'documento' | 'imagem';

export interface LibraryTextDoc {
  id: string;
  uid: string;
  scope: LibraryDocScope;
  category: LibraryDocCategory;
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

export type LibraryTextDocInput = {
  category?: LibraryDocCategory;
  title: string;
  fileName?: string;
  clientName?: string;
  clientDocument?: string;
  docDate?: string;
  year?: string;
  startDate?: string;
  endDate?: string;
  financialTerms?: string;
  keyClauses?: string;
  notes?: string;
  rawSummary?: string;
  aiEnabled?: boolean;
};

interface FirestoreDocItem {
  name?: string;
  fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
}

const VALID_DOC_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

function normalizeCategory(raw: unknown): LibraryDocCategory {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'contrato' || val === 'imagem') return val;
  return 'documento';
}

function normalizeForSearch(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class LibraryDocsService {
  private readonly googleAuth = createFirestoreGoogleAuth();
  private readonly memoryStore = new Map<string, Map<string, LibraryTextDoc>>();

  private getUserMap(uid: string): Map<string, LibraryTextDoc> {
    let userMap = this.memoryStore.get(uid);
    if (!userMap) {
      userMap = new Map<string, LibraryTextDoc>();
      this.memoryStore.set(uid, userMap);
    }
    return userMap;
  }

  private async getAccessContext(): Promise<{ baseUrl: string; token: string } | null> {
    const projectId = getFirestoreProjectId();
    if (!projectId) return null;
    try {
      const client = await this.googleAuth.getClient();
      const token = (await client.getAccessToken())?.token;
      if (!token) return null;
      return { baseUrl: getFirestoreDocumentsBaseUrl(projectId), token };
    } catch (err: unknown) {
      logNonFatalError('LibraryDocsService.getAccessContext', err);
      return null;
    }
  }

  private toFirestoreFields(doc: LibraryTextDoc): Record<string, { stringValue?: string; booleanValue?: boolean }> {
    return {
      id: { stringValue: doc.id },
      uid: { stringValue: doc.uid },
      scope: { stringValue: doc.scope },
      category: { stringValue: doc.category },
      title: { stringValue: doc.title },
      fileName: { stringValue: doc.fileName },
      clientName: { stringValue: doc.clientName },
      clientDocument: { stringValue: doc.clientDocument },
      docDate: { stringValue: doc.docDate },
      year: { stringValue: doc.year },
      startDate: { stringValue: doc.startDate },
      endDate: { stringValue: doc.endDate },
      financialTerms: { stringValue: doc.financialTerms },
      keyClauses: { stringValue: doc.keyClauses },
      notes: { stringValue: doc.notes },
      rawSummary: { stringValue: doc.rawSummary },
      aiEnabled: { booleanValue: doc.aiEnabled },
      createdAt: { stringValue: doc.createdAt },
      updatedAt: { stringValue: doc.updatedAt },
    };
  }

  private fromFirestoreDoc(uid: string, item: FirestoreDocItem): LibraryTextDoc | null {
    const f = item.fields;
    if (!f) return null;
    const id = f.id?.stringValue || item.name?.split('/').pop() || '';
    if (!id || !VALID_DOC_ID_RE.test(id)) return null;
    const scope: LibraryDocScope = f.scope?.stringValue === 'empresa' ? 'empresa' : 'individual';
    return {
      id,
      uid,
      scope,
      category: normalizeCategory(f.category?.stringValue),
      title: f.title?.stringValue || 'Documento',
      fileName: f.fileName?.stringValue || '',
      clientName: f.clientName?.stringValue || '',
      clientDocument: f.clientDocument?.stringValue || '',
      docDate: f.docDate?.stringValue || '',
      year: f.year?.stringValue || '',
      startDate: f.startDate?.stringValue || '',
      endDate: f.endDate?.stringValue || '',
      financialTerms: f.financialTerms?.stringValue || '',
      keyClauses: f.keyClauses?.stringValue || '',
      notes: f.notes?.stringValue || '',
      rawSummary: f.rawSummary?.stringValue || '',
      aiEnabled: f.aiEnabled?.booleanValue !== false,
      createdAt: f.createdAt?.stringValue || new Date().toISOString(),
      updatedAt: f.updatedAt?.stringValue || new Date().toISOString(),
    };
  }

  public async listDocs(uid: string, scope: LibraryDocScope): Promise<LibraryTextDoc[]> {
    const ctx = await this.getAccessContext();
    if (ctx) {
      try {
        const res = await fetchWithTimeout(
          `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/library_docs?pageSize=200`,
          { headers: { Authorization: `Bearer ${ctx.token}` } },
          6000
        );
        if (res.ok) {
          const body = (await res.json()) as { documents?: FirestoreDocItem[] };
          const userMap = this.getUserMap(uid);
          for (const item of body.documents || []) {
            const parsed = this.fromFirestoreDoc(uid, item);
            if (parsed) userMap.set(parsed.id, parsed);
          }
        }
      } catch (err: unknown) {
        logNonFatalError('LibraryDocsService.listDocs.firestore', err);
      }
    }

    const userMap = this.getUserMap(uid);
    return Array.from(userMap.values())
      .filter((d) => d.scope === scope)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  public async createDoc(
    uid: string,
    scope: LibraryDocScope,
    input: LibraryTextDocInput
  ): Promise<LibraryTextDoc> {
    const nowIso = new Date().toISOString();
    const id = `DOC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const docDate = cleanText(input.docDate, 40);
    const derivedYear =
      cleanText(input.year, 10) ||
      (docDate.match(/\b(19|20)\d{2}\b/)?.[0] ?? String(new Date().getFullYear()));

    const doc: LibraryTextDoc = {
      id,
      uid,
      scope,
      category: normalizeCategory(input.category),
      title: cleanText(input.title, 180) || 'Documento sem título',
      fileName: cleanText(input.fileName, 160),
      clientName: cleanText(input.clientName, 140),
      clientDocument: cleanText(input.clientDocument, 40),
      docDate,
      year: derivedYear,
      startDate: cleanText(input.startDate, 40),
      endDate: cleanText(input.endDate, 40),
      financialTerms: cleanText(input.financialTerms, 1500),
      keyClauses: cleanText(input.keyClauses, 2500),
      notes: cleanText(input.notes, 1500),
      rawSummary: cleanText(input.rawSummary, 4000),
      aiEnabled: input.aiEnabled !== false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.getUserMap(uid).set(doc.id, doc);

    const ctx = await this.getAccessContext();
    if (ctx) {
      try {
        await fetchWithTimeout(
          `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/library_docs/${encodeURIComponent(doc.id)}`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${ctx.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ fields: this.toFirestoreFields(doc) }),
          },
          6000
        );
      } catch (err: unknown) {
        logNonFatalError('LibraryDocsService.createDoc.firestore', err);
      }
    }

    return doc;
  }

  public async updateDoc(
    uid: string,
    docId: string,
    scope: LibraryDocScope,
    patch: Partial<LibraryTextDocInput>
  ): Promise<LibraryTextDoc | null> {
    if (!VALID_DOC_ID_RE.test(docId)) return null;
    const docs = await this.listDocs(uid, scope);
    const existing = docs.find((d) => d.id === docId && d.scope === scope);
    if (!existing) return null;

    const updated: LibraryTextDoc = {
      ...existing,
      category: patch.category !== undefined ? normalizeCategory(patch.category) : existing.category,
      title: patch.title !== undefined ? cleanText(patch.title, 180) || existing.title : existing.title,
      fileName: patch.fileName !== undefined ? cleanText(patch.fileName, 160) : existing.fileName,
      clientName: patch.clientName !== undefined ? cleanText(patch.clientName, 140) : existing.clientName,
      clientDocument: patch.clientDocument !== undefined ? cleanText(patch.clientDocument, 40) : existing.clientDocument,
      docDate: patch.docDate !== undefined ? cleanText(patch.docDate, 40) : existing.docDate,
      year: patch.year !== undefined ? cleanText(patch.year, 10) : existing.year,
      startDate: patch.startDate !== undefined ? cleanText(patch.startDate, 40) : existing.startDate,
      endDate: patch.endDate !== undefined ? cleanText(patch.endDate, 40) : existing.endDate,
      financialTerms: patch.financialTerms !== undefined ? cleanText(patch.financialTerms, 1500) : existing.financialTerms,
      keyClauses: patch.keyClauses !== undefined ? cleanText(patch.keyClauses, 2500) : existing.keyClauses,
      notes: patch.notes !== undefined ? cleanText(patch.notes, 1500) : existing.notes,
      rawSummary: patch.rawSummary !== undefined ? cleanText(patch.rawSummary, 4000) : existing.rawSummary,
      aiEnabled: patch.aiEnabled !== undefined ? Boolean(patch.aiEnabled) : existing.aiEnabled,
      updatedAt: new Date().toISOString(),
    };

    this.getUserMap(uid).set(updated.id, updated);

    const ctx = await this.getAccessContext();
    if (ctx) {
      try {
        await fetchWithTimeout(
          `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/library_docs/${encodeURIComponent(updated.id)}`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${ctx.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ fields: this.toFirestoreFields(updated) }),
          },
          6000
        );
      } catch (err: unknown) {
        logNonFatalError('LibraryDocsService.updateDoc.firestore', err);
      }
    }

    return updated;
  }

  public async deleteDoc(uid: string, docId: string, scope: LibraryDocScope): Promise<boolean> {
    if (!VALID_DOC_ID_RE.test(docId)) return false;
    const docs = await this.listDocs(uid, scope);
    const existing = docs.find((d) => d.id === docId && d.scope === scope);
    if (!existing) return false;

    this.getUserMap(uid).delete(docId);

    const ctx = await this.getAccessContext();
    if (ctx) {
      try {
        await fetchWithTimeout(
          `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/library_docs/${encodeURIComponent(docId)}`,
          { method: 'DELETE', headers: { Authorization: `Bearer ${ctx.token}` } },
          6000
        );
      } catch (err: unknown) {
        logNonFatalError('LibraryDocsService.deleteDoc.firestore', err);
      }
    }

    return true;
  }

  public async deleteUserDocsByScope(uid: string, scope: LibraryDocScope): Promise<void> {
    const docs = await this.listDocs(uid, scope);
    const userMap = this.getUserMap(uid);
    const ctx = await this.getAccessContext();
    for (const d of docs) {
      userMap.delete(d.id);
      if (ctx) {
        await fetchWithTimeout(
          `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/library_docs/${encodeURIComponent(d.id)}`,
          { method: 'DELETE', headers: { Authorization: `Bearer ${ctx.token}` } },
          5000
        ).catch(() => undefined);
      }
    }
  }

  public async deleteAllUserDocs(uid: string): Promise<void> {
    await this.deleteUserDocsByScope(uid, 'individual');
    await this.deleteUserDocsByScope(uid, 'empresa');
    this.memoryStore.delete(uid);
  }

  /**
   * Seleciona de forma leve/compacta até `maxDocs` documentos com `aiEnabled: true` do mesmo escopo,
   * priorizando itens mencionados ou semanticamente próximos à pergunta do usuário.
   */
  public async selectRelevantDocsForChat(
    uid: string,
    scope: LibraryDocScope,
    prompt: string,
    maxDocs = 5
  ): Promise<LibraryTextDoc[]> {
    const allDocs = await this.listDocs(uid, scope);
    const enabled = allDocs.filter((d) => d.aiEnabled);
    if (enabled.length === 0) return [];
    if (enabled.length <= maxDocs) return enabled;

    const queryTokens = normalizeForSearch(prompt)
      .split(' ')
      .filter((t) => t.length >= 3);

    const scored = enabled.map((doc) => {
      const haystack = normalizeForSearch(
        `${doc.title} ${doc.clientName} ${doc.year} ${doc.category} ${doc.financialTerms} ${doc.keyClauses} ${doc.notes} ${doc.rawSummary}`
      );
      let score = 0;
      for (const token of queryTokens) {
        if (haystack.includes(token)) score += 2;
      }
      if (doc.clientName && normalizeForSearch(prompt).includes(normalizeForSearch(doc.clientName))) {
        score += 10;
      }
      if (doc.title && normalizeForSearch(prompt).includes(normalizeForSearch(doc.title))) {
        score += 10;
      }
      return { doc, score };
    });

    scored.sort((a, b) => b.score - a.score || Date.parse(b.doc.updatedAt) - Date.parse(a.doc.updatedAt));
    return scored.slice(0, maxDocs).map((s) => s.doc);
  }
}
