import crypto from 'crypto';
import { getFirestoreDocumentsBaseUrl, getFirestoreProjectId } from '../security/firestore-rest-client';
import { fetchWithTimeout } from '../security/fetch-with-timeout';
import { logNonFatalError } from '../security/safe-log';

export type ChatScope = 'personal' | 'corporate';

export interface StoredChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  agentBadge: string;
  createdAt: string;
  createdAtMs: number;
  threadId: string;
}

export interface StoredChatThread {
  threadId: string;
  title: string;
  lastMessagePreview: string;
  professionSignature: string;
  scope: ChatScope;
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
  updatedAtMs: number;
}

interface FirestoreAuthLike {
  getClient(): Promise<{
    getAccessToken(): Promise<{ token?: string | null } | string | null>;
  }>;
}

interface FirestoreFieldMap {
  [key: string]: {
    stringValue?: string;
    integerValue?: string;
    booleanValue?: boolean;
  };
}

interface FirestoreListDocumentsResponse {
  documents?: Array<{
    name?: string;
    fields?: FirestoreFieldMap;
  }>;
}

const VALID_THREAD_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const MAX_STORED_TEXT_CHARS = 4000;
const MAX_MEMORY_CACHE_THREADS = 300;
const MAX_MEMORY_MESSAGES_PER_THREAD = 40;

function sanitizeThreadId(raw?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return VALID_THREAD_ID_RE.test(trimmed) ? trimmed : null;
}

function generateThreadId(): string {
  return `thr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function generateMessageId(timestampMs: number, suffix: string): string {
  return `${String(timestampMs).padStart(14, '0')}_${suffix}_${crypto.randomBytes(3).toString('hex')}`;
}

function buildCleanThreadTitle(rawText: string): string {
  const cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Nova conversa';
  if (cleaned.length <= 64) return cleaned;
  const sliced = cleaned.slice(0, 64);
  const lastSpace = sliced.lastIndexOf(' ');
  const base = lastSpace >= 24 ? sliced.slice(0, lastSpace) : sliced;
  return `${base.trim()}...`;
}

function buildMessagePreview(rawText: string): string {
  const cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= 110) return cleaned;
  return `${cleaned.slice(0, 107).trim()}...`;
}

function decodeDocThread(docName: string, fields: FirestoreFieldMap): StoredChatThread | null {
  const threadId = fields.threadId?.stringValue || docName.split('/').pop() || '';
  if (!threadId || !VALID_THREAD_ID_RE.test(threadId)) return null;
  const scopeRaw = fields.scope?.stringValue;
  const scope: ChatScope = scopeRaw === 'corporate' ? 'corporate' : 'personal';
  const createdAt = fields.createdAt?.stringValue || new Date().toISOString();
  const updatedAt = fields.updatedAt?.stringValue || createdAt;
  const updatedAtMs = Number(fields.updatedAtMs?.integerValue || Date.parse(updatedAt) || Date.now());
  return {
    threadId,
    title: fields.title?.stringValue || '',
    lastMessagePreview: fields.lastMessagePreview?.stringValue || '',
    professionSignature: fields.professionSignature?.stringValue || '',
    scope,
    pinned: fields.pinned?.booleanValue === true,
    createdAt,
    updatedAt,
    updatedAtMs,
  };
}

function decodeDocMessage(docName: string, fields: FirestoreFieldMap, fallbackThreadId: string): StoredChatMessage | null {
  const roleRaw = fields.role?.stringValue;
  const role: 'user' | 'assistant' | null = roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : null;
  const text = fields.text?.stringValue || '';
  if (!role || !text.trim()) return null;
  const createdAt = fields.createdAt?.stringValue || new Date().toISOString();
  const createdAtMs = Number(fields.createdAtMs?.integerValue || Date.parse(createdAt) || Date.now());
  const id = docName.split('/').pop() || generateMessageId(createdAtMs, role[0]);
  return {
    id,
    role,
    text,
    agentBadge: fields.agentBadge?.stringValue || (role === 'assistant' ? 'Alya' : ''),
    createdAt,
    createdAtMs,
    threadId: fields.threadId?.stringValue || fallbackThreadId,
  };
}

export class ChatMemoryService {
  private readonly firestoreAuth: FirestoreAuthLike;
  // Bounded in-memory fallback (for local dev / tests without Firestore ADC)
  private readonly activeThreadMemory = new Map<string, { threadId: string; professionSignature: string }>();
  private readonly threadMessagesMemory = new Map<string, StoredChatMessage[]>();
  private readonly threadMetadataMemory = new Map<string, StoredChatThread>();
  private readonly introCompletedMemory = new Map<string, boolean>();

  constructor(firestoreAuth: FirestoreAuthLike) {
    this.firestoreAuth = firestoreAuth;
  }

  private getScopeKey(uid: string, scope: ChatScope): string {
    return `${uid}:${scope}`;
  }

  private getThreadCacheKey(uid: string, threadId: string): string {
    return `${uid}:${threadId}`;
  }

  private async getAccessContext(): Promise<{ baseUrl: string; token: string } | null> {
    const projectId = getFirestoreProjectId();
    if (!projectId) return null;
    try {
      const client = await this.firestoreAuth.getClient();
      const raw = await client.getAccessToken();
      const token = typeof raw === 'string' ? raw : raw?.token || '';
      if (!token) return null;
      return {
        baseUrl: getFirestoreDocumentsBaseUrl(projectId),
        token,
      };
    } catch (err: unknown) {
      logNonFatalError('ChatMemoryService.getAccessContext', err);
      return null;
    }
  }

  private setMemoryMessages(uid: string, threadId: string, messages: StoredChatMessage[]): void {
    const key = this.getThreadCacheKey(uid, threadId);
    if (!this.threadMessagesMemory.has(key) && this.threadMessagesMemory.size >= MAX_MEMORY_CACHE_THREADS) {
      const oldest = this.threadMessagesMemory.keys().next().value;
      if (oldest !== undefined) this.threadMessagesMemory.delete(oldest);
    }
    this.threadMessagesMemory.set(key, messages.slice(-MAX_MEMORY_MESSAGES_PER_THREAD));
  }

  private setMemoryThreadMeta(uid: string, thread: StoredChatThread): void {
    const key = this.getThreadCacheKey(uid, thread.threadId);
    if (!this.threadMetadataMemory.has(key) && this.threadMetadataMemory.size >= MAX_MEMORY_CACHE_THREADS) {
      const oldest = this.threadMetadataMemory.keys().next().value;
      if (oldest !== undefined) this.threadMetadataMemory.delete(oldest);
    }
    this.threadMetadataMemory.set(key, thread);
  }

  public async getThreadMetadata(uid: string, threadId: string): Promise<StoredChatThread | null> {
    const safeThreadId = sanitizeThreadId(threadId);
    if (!uid || !safeThreadId) return null;

    const cached = this.threadMetadataMemory.get(this.getThreadCacheKey(uid, safeThreadId));
    const ctx = await this.getAccessContext();
    if (ctx) {
      try {
        const threadUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads/${encodeURIComponent(safeThreadId)}`;
        const res = await fetchWithTimeout(
          threadUrl,
          { headers: { Authorization: `Bearer ${ctx.token}` } },
          4000
        );
        if (res.ok) {
          const doc = (await res.json()) as { name?: string; fields?: FirestoreFieldMap };
          if (doc?.fields) {
            const parsed = decodeDocThread(doc.name || safeThreadId, doc.fields);
            if (parsed) {
              this.setMemoryThreadMeta(uid, parsed);
              return parsed;
            }
          }
        }
      } catch (err: unknown) {
        logNonFatalError('ChatMemoryService.getThreadMetadata.firestore', err);
      }
    }

    return cached || null;
  }

  public async listThreads(
    uid: string,
    scope: ChatScope,
    limit = 30
  ): Promise<{ activeThreadId: string | null; threads: StoredChatThread[] }> {
    const safeLimit = Math.min(Math.max(Number(limit || 30), 1), 50);
    const scopeKey = this.getScopeKey(uid, scope);
    let activeThreadId: string | null = this.activeThreadMemory.get(scopeKey)?.threadId || null;
    const ctx = await this.getAccessContext();

    if (ctx) {
      try {
        const stateUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatState/${encodeURIComponent(scope)}`;
        const threadsListUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads?pageSize=60`;
        const [stateRes, listRes] = await Promise.all([
          fetchWithTimeout(stateUrl, { headers: { Authorization: `Bearer ${ctx.token}` } }, 4000).catch(() => null),
          fetchWithTimeout(threadsListUrl, { headers: { Authorization: `Bearer ${ctx.token}` } }, 4500),
        ]);

        if (stateRes && stateRes.ok) {
          const stateDoc = (await stateRes.json()) as { fields?: FirestoreFieldMap };
          const storedId = sanitizeThreadId(stateDoc?.fields?.activeThreadId?.stringValue);
          if (storedId) activeThreadId = storedId;
        }

        if (listRes.ok) {
          const body = (await listRes.json()) as FirestoreListDocumentsResponse;
          const docs = Array.isArray(body?.documents) ? body.documents : [];
          const parsed: StoredChatThread[] = [];
          for (const doc of docs) {
            if (!doc?.fields) continue;
            const thr = decodeDocThread(doc.name || '', doc.fields);
            if (!thr) continue;
            if (thr.scope !== scope) continue;
            // Se for thread legada (sem title/preview) mas for a thread ativa, mantém como recuperável
            if (!thr.title && !thr.lastMessagePreview) {
              if (activeThreadId && thr.threadId === activeThreadId) {
                const recovered = await this.getRecentMessages(uid, scope, {
                  threadId: thr.threadId,
                  limit: 6,
                });
                if (recovered.messages.length === 0) continue;
                const firstUser = recovered.messages.find((m) => m.role === 'user');
                const lastMsg = recovered.messages[recovered.messages.length - 1];
                thr.title = buildCleanThreadTitle(firstUser?.text || lastMsg?.text || 'Conversa');
                thr.lastMessagePreview = buildMessagePreview(lastMsg?.text || '');
                thr.updatedAt = lastMsg?.createdAt || thr.updatedAt;
                thr.updatedAtMs = lastMsg?.createdAtMs || thr.updatedAtMs;
              } else {
                continue;
              }
            }
            this.setMemoryThreadMeta(uid, thr);
            parsed.push(thr);
          }
          parsed.sort(
            (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAtMs - a.updatedAtMs
          );
          return { activeThreadId, threads: parsed.slice(0, safeLimit) };
        } else {
          console.warn(`[ChatMemoryService.listThreads] Firestore GET chatThreads HTTP ${listRes.status}`);
        }
      } catch (err: unknown) {
        logNonFatalError('ChatMemoryService.listThreads.firestore', err);
      }
    }

    const prefix = `${uid}:`;
    const localThreads: StoredChatThread[] = [];
    for (const [key, thr] of this.threadMetadataMemory.entries()) {
      if (!key.startsWith(prefix)) continue;
      if (thr.scope !== scope) continue;
      if (!thr.title && !thr.lastMessagePreview) continue;
      localThreads.push(thr);
    }
    localThreads.sort(
      (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAtMs - a.updatedAtMs
    );
    return { activeThreadId, threads: localThreads.slice(0, safeLimit) };
  }

  public async hasPreviousThreads(uid: string): Promise<boolean> {
    if (!uid) return false;
    const prefix = `${uid}:`;
    for (const [key, thr] of this.threadMetadataMemory.entries()) {
      if (key.startsWith(prefix) && (thr.title || thr.lastMessagePreview)) {
        return true;
      }
    }

    const ctx = await this.getAccessContext();
    if (!ctx) return false;

    try {
      const threadsListUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads?pageSize=5`;
      const res = await fetchWithTimeout(
        threadsListUrl,
        { headers: { Authorization: `Bearer ${ctx.token}` } },
        4000
      );
      if (!res.ok) return false;
      const body = (await res.json()) as FirestoreListDocumentsResponse;
      const docs = Array.isArray(body?.documents) ? body.documents : [];
      return docs.some((doc) => {
        const fields = doc?.fields;
        if (!fields) return false;
        return Boolean(fields.title?.stringValue || fields.lastMessagePreview?.stringValue);
      });
    } catch (err: unknown) {
      logNonFatalError('ChatMemoryService.hasPreviousThreads.firestore', err);
      return false;
    }
  }

  public async getAlyaIntroCompleted(uid: string): Promise<boolean> {
    if (!uid) return false;
    if (this.introCompletedMemory.has(uid)) {
      return this.introCompletedMemory.get(uid) === true;
    }

    const ctx = await this.getAccessContext();
    if (ctx) {
      try {
        const userUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}?mask.fieldPaths=alyaIntroCompleted`;
        const res = await fetchWithTimeout(
          userUrl,
          { headers: { Authorization: `Bearer ${ctx.token}` } },
          4000
        );
        if (res.ok) {
          const doc = (await res.json()) as { fields?: FirestoreFieldMap };
          const completed = doc?.fields?.alyaIntroCompleted?.booleanValue === true;
          if (this.introCompletedMemory.size >= MAX_MEMORY_CACHE_THREADS && !this.introCompletedMemory.has(uid)) {
            const oldest = this.introCompletedMemory.keys().next().value;
            if (oldest !== undefined) this.introCompletedMemory.delete(oldest);
          }
          this.introCompletedMemory.set(uid, completed);
          return completed;
        }
      } catch (err: unknown) {
        logNonFatalError('ChatMemoryService.getAlyaIntroCompleted.firestore', err);
      }
    }

    return false;
  }

  public async markAlyaIntroCompleted(uid: string): Promise<void> {
    if (!uid) return;
    if (this.introCompletedMemory.size >= MAX_MEMORY_CACHE_THREADS && !this.introCompletedMemory.has(uid)) {
      const oldest = this.introCompletedMemory.keys().next().value;
      if (oldest !== undefined) this.introCompletedMemory.delete(oldest);
    }
    this.introCompletedMemory.set(uid, true);

    const ctx = await this.getAccessContext();
    if (!ctx) return;

    try {
      const userUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}?updateMask.fieldPaths=alyaIntroCompleted`;
      await fetchWithTimeout(
        userUrl,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${ctx.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields: {
              alyaIntroCompleted: { booleanValue: true },
            },
          }),
        },
        4000
      );
    } catch (err: unknown) {
      logNonFatalError('ChatMemoryService.markAlyaIntroCompleted.firestore', err);
    }
  }

  public async resolveActiveThreadId(
    uid: string,
    scope: ChatScope,
    requestedThreadId?: string,
    professionSignature?: string
  ): Promise<string> {
    const validRequested = sanitizeThreadId(requestedThreadId);
    const cleanSig = String(professionSignature || '').trim().slice(0, 200);
    if (validRequested) {
      if (cleanSig) {
        const meta = await this.getThreadMetadata(uid, validRequested);
        if (meta && meta.professionSignature && meta.professionSignature !== cleanSig) {
          // Isolamento estrito de profissão: evita contaminar nova profissão com thread de outra profissão
          const rotated = await this.startNewThread(uid, scope, cleanSig);
          return rotated.threadId;
        }
      }
      return validRequested;
    }

    const scopeKey = this.getScopeKey(uid, scope);
    const ctx = await this.getAccessContext();

    if (ctx) {
      try {
        const stateUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatState/${encodeURIComponent(scope)}`;
        const res = await fetchWithTimeout(
          stateUrl,
          { headers: { Authorization: `Bearer ${ctx.token}` } },
          4000
        );
        if (res.ok) {
          const doc = (await res.json()) as { fields?: FirestoreFieldMap };
          const storedId = sanitizeThreadId(doc?.fields?.activeThreadId?.stringValue);
          const storedSig = String(doc?.fields?.professionSignature?.stringValue || '').trim();
          if (storedId) {
            if (cleanSig && storedSig && storedSig !== cleanSig) {
              // Usuário trocou de profissão/subnicho: inicia nova thread isolada sem apagar a anterior
              const rotated = await this.startNewThread(uid, scope, cleanSig);
              return rotated.threadId;
            }
            this.activeThreadMemory.set(scopeKey, { threadId: storedId, professionSignature: storedSig || cleanSig });
            return storedId;
          }
        }
      } catch (err: unknown) {
        logNonFatalError('ChatMemoryService.resolveActiveThreadId.read', err);
      }
    }

    const cached = this.activeThreadMemory.get(scopeKey);
    if (cached) {
      if (cleanSig && cached.professionSignature && cached.professionSignature !== cleanSig) {
        const rotated = await this.startNewThread(uid, scope, cleanSig);
        return rotated.threadId;
      }
      if (cleanSig && !cached.professionSignature) {
        this.activeThreadMemory.set(scopeKey, { threadId: cached.threadId, professionSignature: cleanSig });
      }
      return cached.threadId;
    }

    const created = await this.startNewThread(uid, scope, cleanSig);
    return created.threadId;
  }

  public async startNewThread(
    uid: string,
    scope: ChatScope,
    professionSignature?: string
  ): Promise<{ threadId: string; createdAt: string }> {
    const threadId = generateThreadId();
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const cleanSig = String(professionSignature || '').trim().slice(0, 200);
    const scopeKey = this.getScopeKey(uid, scope);
    this.activeThreadMemory.set(scopeKey, { threadId, professionSignature: cleanSig });
    this.setMemoryMessages(uid, threadId, []);
    this.setMemoryThreadMeta(uid, {
      threadId,
      title: '',
      lastMessagePreview: '',
      professionSignature: cleanSig,
      scope,
      createdAt,
      updatedAt: createdAt,
      updatedAtMs: nowMs,
    });

    const ctx = await this.getAccessContext();
    if (ctx) {
      const threadUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads/${encodeURIComponent(threadId)}`;
      const stateUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatState/${encodeURIComponent(scope)}`;
      const headers = {
        Authorization: `Bearer ${ctx.token}`,
        'Content-Type': 'application/json',
      };

      await Promise.all([
        fetchWithTimeout(
          threadUrl,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              fields: {
                threadId: { stringValue: threadId },
                uid: { stringValue: uid },
                scope: { stringValue: scope },
                professionSignature: { stringValue: cleanSig },
                createdAt: { stringValue: createdAt },
                updatedAt: { stringValue: createdAt },
                updatedAtMs: { integerValue: String(nowMs) },
              },
            }),
          },
          4000
        ).catch((err: unknown) => logNonFatalError('ChatMemoryService.startNewThread.thread', err)),
        fetchWithTimeout(
          stateUrl,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              fields: {
                activeThreadId: { stringValue: threadId },
                scope: { stringValue: scope },
                professionSignature: { stringValue: cleanSig },
                updatedAt: { stringValue: createdAt },
              },
            }),
          },
          4000
        ).catch((err: unknown) => logNonFatalError('ChatMemoryService.startNewThread.state', err)),
      ]);
    }

    return { threadId, createdAt };
  }

  public async getRecentMessages(
    uid: string,
    scope: ChatScope,
    options?: { threadId?: string; limit?: number; professionSignature?: string }
  ): Promise<{ threadId: string; messages: StoredChatMessage[] }> {
    const limit = Math.min(Math.max(Number(options?.limit || 12), 1), 30);
    const threadId = await this.resolveActiveThreadId(uid, scope, options?.threadId, options?.professionSignature);
    const ctx = await this.getAccessContext();

    if (ctx) {
      try {
        const messagesListUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads/${encodeURIComponent(threadId)}/messages?pageSize=60`;
        const res = await fetchWithTimeout(
          messagesListUrl,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${ctx.token}`,
            },
          },
          4500
        );

        if (res.ok) {
          const body = (await res.json()) as FirestoreListDocumentsResponse;
          const docs = Array.isArray(body?.documents) ? body.documents : [];
          const parsed: StoredChatMessage[] = [];
          for (const doc of docs) {
            if (!doc?.fields) continue;
            const msg = decodeDocMessage(doc.name || '', doc.fields, threadId);
            if (msg) parsed.push(msg);
          }
          parsed.sort((a, b) => a.createdAtMs - b.createdAtMs);
          const sliced = parsed.slice(-limit);
          this.setMemoryMessages(uid, threadId, parsed);
          return { threadId, messages: sliced };
        } else if (res.status !== 404) {
          console.warn(`[ChatMemoryService.getRecentMessages] Firestore GET messages HTTP ${res.status}`);
        }
      } catch (err: unknown) {
        logNonFatalError('ChatMemoryService.getRecentMessages.firestore', err);
      }
    }

    const cached = this.threadMessagesMemory.get(this.getThreadCacheKey(uid, threadId)) || [];
    return { threadId, messages: cached.slice(-limit) };
  }

  public async appendTurn(
    uid: string,
    scope: ChatScope,
    threadId: string,
    turn: { userText: string; assistantText: string; agentBadge: string; professionSignature?: string }
  ): Promise<void> {
    const cleanSig = String(turn.professionSignature || '').trim().slice(0, 200);
    const safeThreadId = sanitizeThreadId(threadId) || (await this.resolveActiveThreadId(uid, scope, undefined, cleanSig));
    const cleanUserText = String(turn.userText || '').trim().slice(0, MAX_STORED_TEXT_CHARS);
    const cleanAssistantText = String(turn.assistantText || '').trim().slice(0, MAX_STORED_TEXT_CHARS);
    const cleanBadge = String(turn.agentBadge || 'Alya').trim().slice(0, 80);

    if (!cleanUserText || !cleanAssistantText) return;

    const nowMs = Date.now();
    const userMsg: StoredChatMessage = {
      id: generateMessageId(nowMs, 'u'),
      role: 'user',
      text: cleanUserText,
      agentBadge: '',
      createdAt: new Date(nowMs).toISOString(),
      createdAtMs: nowMs,
      threadId: safeThreadId,
    };
    const assistantMsg: StoredChatMessage = {
      id: generateMessageId(nowMs + 1, 'a'),
      role: 'assistant',
      text: cleanAssistantText,
      agentBadge: cleanBadge,
      createdAt: new Date(nowMs + 1).toISOString(),
      createdAtMs: nowMs + 1,
      threadId: safeThreadId,
    };

    const existingCache = this.threadMessagesMemory.get(this.getThreadCacheKey(uid, safeThreadId)) || [];
    this.setMemoryMessages(uid, safeThreadId, [...existingCache, userMsg, assistantMsg]);
    const existingState = this.activeThreadMemory.get(this.getScopeKey(uid, scope));
    const resolvedSig = cleanSig || existingState?.professionSignature || '';
    this.activeThreadMemory.set(this.getScopeKey(uid, scope), {
      threadId: safeThreadId,
      professionSignature: resolvedSig,
    });

    const existingMeta =
      this.threadMetadataMemory.get(this.getThreadCacheKey(uid, safeThreadId)) ||
      (await this.getThreadMetadata(uid, safeThreadId));
    const threadTitle = existingMeta?.title || buildCleanThreadTitle(cleanUserText);
    const threadCreatedAt = existingMeta?.createdAt || userMsg.createdAt;
    const lastMessagePreview = buildMessagePreview(cleanAssistantText);
    const updatedThreadMeta: StoredChatThread = {
      threadId: safeThreadId,
      title: threadTitle,
      lastMessagePreview,
      professionSignature: resolvedSig || existingMeta?.professionSignature || '',
      scope,
      pinned: Boolean(existingMeta?.pinned),
      createdAt: threadCreatedAt,
      updatedAt: assistantMsg.createdAt,
      updatedAtMs: assistantMsg.createdAtMs,
    };
    this.setMemoryThreadMeta(uid, updatedThreadMeta);

    const ctx = await this.getAccessContext();
    if (!ctx) return;

    const headers = {
      Authorization: `Bearer ${ctx.token}`,
      'Content-Type': 'application/json',
    };
    const threadBase = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads/${encodeURIComponent(safeThreadId)}`;
    const stateUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatState/${encodeURIComponent(scope)}`;

    const writeMessage = (msg: StoredChatMessage) =>
      fetchWithTimeout(
        `${threadBase}/messages/${encodeURIComponent(msg.id)}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            fields: {
              role: { stringValue: msg.role },
              text: { stringValue: msg.text },
              agentBadge: { stringValue: msg.agentBadge },
              createdAt: { stringValue: msg.createdAt },
              createdAtMs: { integerValue: String(msg.createdAtMs) },
              threadId: { stringValue: msg.threadId },
            },
          }),
        },
        4500
      );

    try {
      const results = await Promise.all([
        writeMessage(userMsg),
        writeMessage(assistantMsg),
        fetchWithTimeout(
          threadBase,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              fields: {
                threadId: { stringValue: safeThreadId },
                uid: { stringValue: uid },
                scope: { stringValue: scope },
                title: { stringValue: threadTitle },
                lastMessagePreview: { stringValue: lastMessagePreview },
                pinned: { booleanValue: Boolean(updatedThreadMeta.pinned) },
                createdAt: { stringValue: threadCreatedAt },
                ...(updatedThreadMeta.professionSignature
                  ? { professionSignature: { stringValue: updatedThreadMeta.professionSignature } }
                  : {}),
                updatedAt: { stringValue: assistantMsg.createdAt },
                updatedAtMs: { integerValue: String(assistantMsg.createdAtMs) },
              },
            }),
          },
          4500
        ),
        fetchWithTimeout(
          stateUrl,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              fields: {
                activeThreadId: { stringValue: safeThreadId },
                scope: { stringValue: scope },
                ...(cleanSig ? { professionSignature: { stringValue: cleanSig } } : {}),
                updatedAt: { stringValue: assistantMsg.createdAt },
              },
            }),
          },
          4500
        ),
      ]);
      const failed = results.filter((r) => !r.ok);
      if (failed.length > 0) {
        console.warn(
          `[ChatMemoryService.appendTurn] ${failed.length} escrita(s) Firestore falharam: statuses=${failed.map((r) => r.status).join(',')}`
        );
      }
    } catch (err: unknown) {
      logNonFatalError('ChatMemoryService.appendTurn.firestore', err);
    }
  }

  /**
   * Atualiza título e/ou estado fixado (pinned) de uma thread do usuário no escopo informado,
   * preservando updatedAtMs para não alterar a ordem das mensagens quando for só renomear/fixar.
   */
  public async updateThread(
    uid: string,
    scope: ChatScope,
    threadId: string,
    patch: { title?: string; pinned?: boolean }
  ): Promise<StoredChatThread | null> {
    const safeId = sanitizeThreadId(threadId);
    if (!uid || !safeId) return null;

    const existing =
      this.threadMetadataMemory.get(this.getThreadCacheKey(uid, safeId)) ||
      (await this.getThreadMetadata(uid, safeId));
    if (!existing || existing.scope !== scope) {
      return null;
    }

    let nextTitle = existing.title || 'Conversa';
    if (patch.title !== undefined) {
      const cleanedTitle = String(patch.title)
        .replace(/[\u0000-\u001F\u007F<>]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      if (!cleanedTitle) return null;
      nextTitle = cleanedTitle;
    }

    const nextPinned = patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(existing.pinned);
    const updatedAtIso = new Date().toISOString();
    const updated: StoredChatThread = {
      ...existing,
      title: nextTitle,
      pinned: nextPinned,
      updatedAt: updatedAtIso,
      updatedAtMs: existing.updatedAtMs,
    };

    this.setMemoryThreadMeta(uid, updated);

    const ctx = await this.getAccessContext();
    if (ctx) {
      try {
        const threadUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads/${encodeURIComponent(safeId)}`;
        await fetchWithTimeout(
          threadUrl,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${ctx.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              fields: {
                threadId: { stringValue: updated.threadId },
                uid: { stringValue: uid },
                scope: { stringValue: updated.scope },
                title: { stringValue: updated.title },
                lastMessagePreview: { stringValue: updated.lastMessagePreview },
                pinned: { booleanValue: Boolean(updated.pinned) },
                createdAt: { stringValue: updated.createdAt },
                ...(updated.professionSignature
                  ? { professionSignature: { stringValue: updated.professionSignature } }
                  : {}),
                updatedAt: { stringValue: updated.updatedAt },
                updatedAtMs: { integerValue: String(updated.updatedAtMs) },
              },
            }),
          },
          4500
        );
      } catch (err: unknown) {
        logNonFatalError('ChatMemoryService.updateThread.firestore', err);
      }
    }

    return updated;
  }

  /**
   * Exclui uma conversa específica e todas as suas mensagens vinculadas para o uid/scope informado.
   */
  public async deleteThread(uid: string, scope: ChatScope, threadId: string): Promise<boolean> {
    const safeId = sanitizeThreadId(threadId);
    if (!uid || !safeId) return false;

    const existing =
      this.threadMetadataMemory.get(this.getThreadCacheKey(uid, safeId)) ||
      (await this.getThreadMetadata(uid, safeId));
    if (!existing || existing.scope !== scope) {
      return false;
    }

    const cacheKey = this.getThreadCacheKey(uid, safeId);
    this.threadMetadataMemory.delete(cacheKey);
    this.threadMessagesMemory.delete(cacheKey);

    const scopeKey = this.getScopeKey(uid, scope);
    const activeState = this.activeThreadMemory.get(scopeKey);
    if (activeState?.threadId === safeId) {
      this.activeThreadMemory.delete(scopeKey);
    }

    const ctx = await this.getAccessContext();
    if (ctx) {
      const headers = { Authorization: `Bearer ${ctx.token}` };
      const encodedUid = encodeURIComponent(uid);
      const threadBase = `${ctx.baseUrl}/users/${encodedUid}/chatThreads/${encodeURIComponent(safeId)}`;
      try {
        const msgsRes = await fetchWithTimeout(
          `${threadBase}/messages?pageSize=100`,
          { method: 'GET', headers },
          5000
        ).catch(() => null);
        if (msgsRes && msgsRes.ok) {
          const msgsBody = (await msgsRes.json()) as FirestoreListDocumentsResponse;
          const msgDocs = Array.isArray(msgsBody?.documents) ? msgsBody.documents : [];
          await Promise.all(
            msgDocs.map((mDoc) => {
              const msgId = mDoc.name?.split('/').pop();
              if (!msgId) return Promise.resolve();
              return fetchWithTimeout(
                `${threadBase}/messages/${encodeURIComponent(msgId)}`,
                { method: 'DELETE', headers },
                4500
              ).catch(() => undefined);
            })
          );
        }

        await fetchWithTimeout(threadBase, { method: 'DELETE', headers }, 4500).catch(() => undefined);

        // Se chatState/{scope} apontava para esta thread, limpa activeThreadId
        const stateUrl = `${ctx.baseUrl}/users/${encodedUid}/chatState/${encodeURIComponent(scope)}`;
        const stateRes = await fetchWithTimeout(stateUrl, { method: 'GET', headers }, 4000).catch(() => null);
        if (stateRes && stateRes.ok) {
          const stateDoc = (await stateRes.json()) as { fields?: FirestoreFieldMap };
          if (stateDoc?.fields?.activeThreadId?.stringValue === safeId) {
            await fetchWithTimeout(stateUrl, { method: 'DELETE', headers }, 4000).catch(() => undefined);
          }
        }
      } catch (err: unknown) {
        logNonFatalError('ChatMemoryService.deleteThread.firestore', err);
      }
    }

    return true;
  }

  /**
   * LGPD: Remove todas as threads, mensagens e estados de chat do usuário no Firestore e na memória local.
   */
  public async deleteUserChatData(uid: string): Promise<void> {
    if (!uid) return;
    this.activeThreadMemory.delete(this.getScopeKey(uid, 'personal'));
    this.activeThreadMemory.delete(this.getScopeKey(uid, 'corporate'));
    this.introCompletedMemory.delete(uid);

    const prefix = `${uid}:`;
    for (const key of Array.from(this.threadMessagesMemory.keys())) {
      if (key.startsWith(prefix)) this.threadMessagesMemory.delete(key);
    }
    for (const key of Array.from(this.threadMetadataMemory.keys())) {
      if (key.startsWith(prefix)) this.threadMetadataMemory.delete(key);
    }

    const ctx = await this.getAccessContext();
    if (!ctx) return;

    const headers = { Authorization: `Bearer ${ctx.token}` };
    const encodedUid = encodeURIComponent(uid);

    try {
      // 1. Deleta chatState (personal & corporate)
      await Promise.all([
        fetchWithTimeout(`${ctx.baseUrl}/users/${encodedUid}/chatState/personal`, { method: 'DELETE', headers }, 4500).catch(() => undefined),
        fetchWithTimeout(`${ctx.baseUrl}/users/${encodedUid}/chatState/corporate`, { method: 'DELETE', headers }, 4500).catch(() => undefined),
      ]);

      // 2. Lista todas as chatThreads do usuário e deleta suas subcoleções messages/* + documento da thread
      const threadsRes = await fetchWithTimeout(
        `${ctx.baseUrl}/users/${encodedUid}/chatThreads?pageSize=100`,
        { method: 'GET', headers },
        5000
      );
      if (!threadsRes.ok) return;
      const body = (await threadsRes.json()) as FirestoreListDocumentsResponse;
      const threadDocs = Array.isArray(body?.documents) ? body.documents : [];

      for (const tDoc of threadDocs) {
        const threadId = tDoc.name?.split('/').pop();
        if (!threadId || !VALID_THREAD_ID_RE.test(threadId)) continue;
        const threadBase = `${ctx.baseUrl}/users/${encodedUid}/chatThreads/${encodeURIComponent(threadId)}`;

        const msgsRes = await fetchWithTimeout(`${threadBase}/messages?pageSize=100`, { method: 'GET', headers }, 5000).catch(() => null);
        if (msgsRes && msgsRes.ok) {
          const msgsBody = (await msgsRes.json()) as FirestoreListDocumentsResponse;
          const msgDocs = Array.isArray(msgsBody?.documents) ? msgsBody.documents : [];
          await Promise.all(
            msgDocs.map((mDoc) => {
              const msgId = mDoc.name?.split('/').pop();
              if (!msgId) return Promise.resolve();
              return fetchWithTimeout(`${threadBase}/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE', headers }, 4500).catch(() => undefined);
            })
          );
        }

        await fetchWithTimeout(threadBase, { method: 'DELETE', headers }, 4500).catch(() => undefined);
      }
    } catch (err: unknown) {
      logNonFatalError('ChatMemoryService.deleteUserChatData.firestore', err);
    }
  }

  /**
   * LGPD: Remove threads, mensagens e estado de chat apenas de um escopo específico ('personal' ou 'corporate').
   */
  public async deleteUserChatDataByScope(uid: string, scope: ChatScope): Promise<void> {
    if (!uid) return;
    this.activeThreadMemory.delete(this.getScopeKey(uid, scope));

    const prefix = `${uid}:`;
    for (const [key, meta] of Array.from(this.threadMetadataMemory.entries())) {
      if (key.startsWith(prefix) && meta.scope === scope) {
        this.threadMetadataMemory.delete(key);
        this.threadMessagesMemory.delete(key);
      }
    }

    const ctx = await this.getAccessContext();
    if (!ctx) return;

    const headers = { Authorization: `Bearer ${ctx.token}` };
    const encodedUid = encodeURIComponent(uid);

    try {
      await fetchWithTimeout(
        `${ctx.baseUrl}/users/${encodedUid}/chatState/${scope}`,
        { method: 'DELETE', headers },
        4500
      ).catch(() => undefined);

      const threadsRes = await fetchWithTimeout(
        `${ctx.baseUrl}/users/${encodedUid}/chatThreads?pageSize=100`,
        { method: 'GET', headers },
        5000
      );
      if (!threadsRes.ok) return;
      const body = (await threadsRes.json()) as FirestoreListDocumentsResponse;
      const threadDocs = Array.isArray(body?.documents) ? body.documents : [];

      for (const tDoc of threadDocs) {
        const docScope = tDoc.fields?.scope?.stringValue;
        if (docScope !== scope) continue;
        const threadId = tDoc.name?.split('/').pop();
        if (!threadId || !VALID_THREAD_ID_RE.test(threadId)) continue;
        const threadBase = `${ctx.baseUrl}/users/${encodedUid}/chatThreads/${encodeURIComponent(threadId)}`;

        const msgsRes = await fetchWithTimeout(`${threadBase}/messages?pageSize=100`, { method: 'GET', headers }, 5000).catch(() => null);
        if (msgsRes && msgsRes.ok) {
          const msgsBody = (await msgsRes.json()) as FirestoreListDocumentsResponse;
          const msgDocs = Array.isArray(msgsBody?.documents) ? msgsBody.documents : [];
          await Promise.all(
            msgDocs.map((mDoc) => {
              const msgId = mDoc.name?.split('/').pop();
              if (!msgId) return Promise.resolve();
              return fetchWithTimeout(`${threadBase}/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE', headers }, 4500).catch(() => undefined);
            })
          );
        }

        await fetchWithTimeout(threadBase, { method: 'DELETE', headers }, 4500).catch(() => undefined);
      }
    } catch (err: unknown) {
      logNonFatalError('ChatMemoryService.deleteUserChatDataByScope.firestore', err);
    }
  }
}
