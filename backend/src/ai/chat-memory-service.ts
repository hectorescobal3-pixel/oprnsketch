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

interface FirestoreRunQueryRow {
  document?: {
    name?: string;
    fields?: FirestoreFieldMap;
  };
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
    if (validRequested) {
      return validRequested;
    }

    const cleanSig = String(professionSignature || '').trim().slice(0, 200);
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
    const createdAt = new Date().toISOString();
    const cleanSig = String(professionSignature || '').trim().slice(0, 200);
    const scopeKey = this.getScopeKey(uid, scope);
    this.activeThreadMemory.set(scopeKey, { threadId, professionSignature: cleanSig });
    this.setMemoryMessages(uid, threadId, []);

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
        const parentUrl = `${ctx.baseUrl}/users/${encodeURIComponent(uid)}/chatThreads/${encodeURIComponent(threadId)}:runQuery`;
        const res = await fetchWithTimeout(
          parentUrl,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${ctx.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'messages' }],
                orderBy: [{ field: { fieldPath: 'createdAtMs' }, direction: 'DESCENDING' }],
                limit,
              },
            }),
          },
          4500
        );

        if (res.ok) {
          const rows = (await res.json()) as FirestoreRunQueryRow[];
          const parsed: StoredChatMessage[] = [];
          for (const row of Array.isArray(rows) ? rows : []) {
            if (!row?.document?.fields) continue;
            const msg = decodeDocMessage(row.document.name || '', row.document.fields, threadId);
            if (msg) parsed.push(msg);
          }
          parsed.reverse(); // Chronological order (oldest -> newest)
          this.setMemoryMessages(uid, threadId, parsed);
          return { threadId, messages: parsed };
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
    this.activeThreadMemory.set(this.getScopeKey(uid, scope), {
      threadId: safeThreadId,
      professionSignature: cleanSig || existingState?.professionSignature || '',
    });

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
      await Promise.all([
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
                ...(cleanSig ? { professionSignature: { stringValue: cleanSig } } : {}),
                updatedAt: { stringValue: assistantMsg.createdAt },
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
    } catch (err: unknown) {
      logNonFatalError('ChatMemoryService.appendTurn.firestore', err);
    }
  }
}
