import { MAX_AI_INPUT_CHARS } from './ai-quota-guard';

export const idParamSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 120 },
  },
} as const;

export const authGoogleBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['idToken'],
  properties: {
    idToken: { type: 'string', minLength: 10, maxLength: 8192 },
    targetScope: { type: 'string', enum: ['PERSONAL', 'CORPORATE'] },
    organizationId: { type: 'string', maxLength: 120 },
  },
} as const;

export const createClientBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 160 },
    email: { type: 'string', minLength: 3, maxLength: 160 },
    phone: { type: 'string', maxLength: 40 },
    documentTaxId: { type: 'string', maxLength: 32 },
    segment: { type: 'string', maxLength: 100 },
    status: { type: 'string', enum: ['ATIVO', 'POTENCIAL', 'INATIVO'] },
    notes: { type: 'string', maxLength: 2000 },
    totalInvoiced: { type: 'number', minimum: 0, maximum: 1000000000 },
    invoicesCount: { type: 'integer', minimum: 0, maximum: 1000000 },
    lastInvoiceDate: { type: 'string', maxLength: 40 },
  },
} as const;

export const updateClientBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 160 },
    email: { type: 'string', minLength: 3, maxLength: 160 },
    phone: { type: 'string', maxLength: 40 },
    documentTaxId: { type: 'string', maxLength: 32 },
    segment: { type: 'string', maxLength: 100 },
    status: { type: 'string', enum: ['ATIVO', 'POTENCIAL', 'INATIVO'] },
    notes: { type: 'string', maxLength: 2000 },
    totalInvoiced: { type: 'number', minimum: 0, maximum: 1000000000 },
    invoicesCount: { type: 'integer', minimum: 0, maximum: 1000000 },
    lastInvoiceDate: { type: 'string', maxLength: 40 },
  },
} as const;

export const createAdBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    format: { type: 'string', maxLength: 40 },
    caption: { type: 'string', maxLength: 4000 },
    imageUrl: { type: 'string', maxLength: 2048 },
    status: { type: 'string', maxLength: 40 },
    aspectRatioLabel: { type: 'string', maxLength: 80 },
  },
} as const;

export const generateAdIdeaBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    profession: { type: 'string', maxLength: 120 },
    segment: { type: 'string', maxLength: 140 },
    format: { type: 'string', enum: ['9:16', '1:1', '16:9'] },
    objective: { type: 'string', enum: ['organic', 'paid'] },
    topic: { type: 'string', maxLength: 300 },
  },
} as const;

export const generateAdImageBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    visualDirection: { type: 'string', maxLength: 700 },
    title: { type: 'string', maxLength: 180 },
    caption: { type: 'string', maxLength: 1200 },
    profession: { type: 'string', maxLength: 120 },
    segment: { type: 'string', maxLength: 140 },
    format: { type: 'string', enum: ['9:16', '1:1', '16:9'] },
    referenceImageBase64: { type: 'string', maxLength: 7000000 },
    referenceImageMimeType: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp'] },
  },
} as const;

export const generateAdVideoBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['format'],
  properties: {
    title: { type: 'string', maxLength: 180 },
    visualDirection: { type: 'string', maxLength: 700 },
    scriptScenes: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hook: { type: 'string', maxLength: 400 },
        development: { type: 'string', maxLength: 600 },
        cta: { type: 'string', maxLength: 350 },
      },
    },
    format: { type: 'string', enum: ['9:16', '16:9'] },
    profession: { type: 'string', maxLength: 120 },
    segment: { type: 'string', maxLength: 140 },
    referenceImageBase64: { type: 'string', maxLength: 7000000 },
    referenceImageMimeType: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp'] },
  },
} as const;

export const adVideoStatusParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['jobId'],
  properties: {
    jobId: { type: 'string', minLength: 8, maxLength: 80, pattern: '^[a-zA-Z0-9_-]+$' },
  },
} as const;

export const generatePhrasesBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    customPrompt: { type: 'string', maxLength: MAX_AI_INPUT_CHARS },
    profession: { type: 'string', maxLength: 120 },
    targetCompany: { type: 'string', maxLength: 160 },
    city: { type: 'string', maxLength: 100 },
    state: { type: 'string', maxLength: 40 },
    userProfession: { type: 'string', maxLength: 120 },
    userSegment: { type: 'string', maxLength: 140 },
    clientRegistrationMode: { type: 'string', enum: ['full', 'rapid'] },
    aiProfile: {
      type: 'object',
      additionalProperties: false,
      properties: {
        objective: { type: 'string', maxLength: 400 },
        documentCollectionFocus: { type: 'boolean' },
        instruction: { type: 'string', maxLength: 600 },
      },
    },
    financeContext: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hasCnpj: { type: 'boolean' },
        taxRegime: { type: 'string', maxLength: 40 },
        taxRegimeLabel: { type: 'string', maxLength: 140 },
        defaultTaxRatePct: { type: 'number', minimum: 0, maximum: 100 },
      },
    },
  },
} as const;

export const aiChatBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: {
    prompt: { type: 'string', minLength: 1, maxLength: MAX_AI_INPUT_CHARS },
    agentId: { type: 'string', maxLength: 80 },
    threadId: { type: 'string', minLength: 4, maxLength: 64, pattern: '^[a-zA-Z0-9_-]+$' },
    startNewThread: { type: 'boolean' },
    history: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sender', 'text'],
        properties: {
          sender: { type: 'string', enum: ['user', 'assistant'] },
          text: { type: 'string', minLength: 1, maxLength: 1500 },
        },
      },
    },
    workspaceSnapshot: { type: 'object', additionalProperties: true, maxProperties: 40 },
    attachment: {
      type: 'object',
      additionalProperties: false,
      required: ['mimeType', 'base64Data'],
      properties: {
        fileName: { type: 'string', maxLength: 160 },
        mimeType: {
          type: 'string',
          enum: [
            'image/jpeg',
            'image/png',
            'image/webp',
            'application/pdf',
            'text/plain',
            'text/csv',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          ],
        },
        base64Data: { type: 'string', minLength: 1, maxLength: 7500000 },
      },
    },
  },
} as const;

export const aiChatHistoryQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    threadId: { type: 'string', minLength: 4, maxLength: 64, pattern: '^[a-zA-Z0-9_-]+$' },
    limit: { type: 'integer', minimum: 1, maximum: 30 },
    scope: { type: 'string', enum: ['personal', 'corporate'] },
  },
} as const;

export const aiChatThreadsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    scope: { type: 'string', enum: ['personal', 'corporate'] },
  },
} as const;

export const aiChatThreadParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', minLength: 4, maxLength: 64, pattern: '^[a-zA-Z0-9_-]+$' },
  },
} as const;

export const aiChatThreadUpdateBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 80 },
    pinned: { type: 'boolean' },
    scope: { type: 'string', enum: ['personal', 'corporate'] },
  },
} as const;

export const aiChatNewBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scope: { type: 'string', enum: ['personal', 'corporate'] },
  },
} as const;

export const prospectingSearchBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: { type: 'string', maxLength: 160 },
    profession: { type: 'string', maxLength: 120 },
    state: { type: 'string', maxLength: 40 },
    city: { type: 'string', maxLength: 120 },
  },
} as const;

export const extractDocumentBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['mimeType', 'base64Data'],
  properties: {
    fileName: { type: 'string', maxLength: 160 },
    mimeType: {
      type: 'string',
      enum: [
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/pdf',
        'text/plain',
        'text/csv',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
    },
    base64Data: { type: 'string', minLength: 1, maxLength: 7500000 },
  },
} as const;

export const aiProspectionBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    profession: { type: 'string', maxLength: 120 },
    state: { type: 'string', maxLength: 20 },
    city: { type: 'string', maxLength: 120 },
    radiusKm: { type: 'number', minimum: 5, maximum: 100 },
  },
} as const;

export const userInitBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    email: { type: 'string', maxLength: 160 },
    name: { type: 'string', maxLength: 160 },
  },
} as const;

export const checkoutBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['plan'],
  properties: {
    plan: { type: 'string', enum: ['essential_monthly', 'pro_lifetime'] },
    email: { type: 'string', maxLength: 160 },
    name: { type: 'string', maxLength: 160 },
    cpf: { type: 'string', maxLength: 25 },
    uid: { type: 'string', maxLength: 160 },
    paymentMethod: { type: 'string', enum: ['PIX', 'CREDIT_CARD'] },
    encryptedCard: { type: 'string', maxLength: 8192 },
    cardHolderName: { type: 'string', maxLength: 160 },
    installments: { type: 'integer', minimum: 1, maximum: 12 },
  },
} as const;

export const activationStatusQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    token: { type: 'string', maxLength: 256 },
    ref: { type: 'string', maxLength: 256 },
    pollSecret: { type: 'string', maxLength: 128 },
  },
} as const;

export const completeActivationBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    token: { type: 'string', maxLength: 256 },
    ref: { type: 'string', maxLength: 256 },
    uid: { type: 'string', maxLength: 160 },
    email: { type: 'string', maxLength: 160 },
    name: { type: 'string', maxLength: 160 },
  },
} as const;

export const teamLinkGenerateBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    companyUsername: { type: 'string', maxLength: 60 },
    companyName: { type: 'string', maxLength: 120 },
    profession: { type: 'string', maxLength: 120 },
    subniche: { type: 'string', maxLength: 120 },
  },
} as const;

export const teamLinkLookupBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code'],
  properties: {
    code: { type: 'string', minLength: 4, maxLength: 32 },
  },
} as const;

export const teamLinkRedeemBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code'],
  properties: {
    companyUsername: { type: 'string', maxLength: 60 },
    code: { type: 'string', minLength: 4, maxLength: 32 },
    memberProfession: { type: 'string', maxLength: 120 },
  },
} as const;

export const clientSensitiveFieldsBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['env', 'records'],
  properties: {
    env: { type: 'string', enum: ['individual', 'empresa'] },
    records: {
      type: 'array',
      maxItems: 5000,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 120 },
          documentTaxId: { type: 'string', maxLength: 64 },
          rg: { type: 'string', maxLength: 64 },
        },
      },
    },
  },
} as const;

export const bindCpfBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['cpf'],
  properties: {
    cpf: { type: 'string', minLength: 11, maxLength: 25 },
  },
} as const;

export const closeWorkspaceBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['scope'],
  properties: {
    scope: { type: 'string', enum: ['personal', 'corporate'] },
  },
} as const;

export const claimHandleBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['companyUsername'],
  properties: {
    companyUsername: { type: 'string', minLength: 2, maxLength: 60 },
    companyName: { type: 'string', maxLength: 120 },
  },
} as const;

export const byokSaveBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['apiKey'],
  properties: {
    apiKey: { type: 'string', minLength: 20, maxLength: 120, pattern: '^AIza[0-9A-Za-z_-]{16,100}$' },
  },
} as const;

export const libraryExtractBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['fileName', 'mimeType', 'base64Data'],
  properties: {
    fileName: { type: 'string', minLength: 1, maxLength: 160 },
    mimeType: {
      type: 'string',
      enum: [
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/pdf',
        'text/plain',
        'text/csv',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
    },
    base64Data: { type: 'string', minLength: 1, maxLength: 7500000 },
  },
} as const;

export const libraryDocsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scope: { type: 'string', enum: ['individual', 'empresa'] },
  },
} as const;

export const libraryDocCreateBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    scope: { type: 'string', enum: ['individual', 'empresa'] },
    category: { type: 'string', enum: ['contrato', 'documento', 'imagem'] },
    title: { type: 'string', minLength: 1, maxLength: 180 },
    fileName: { type: 'string', maxLength: 160 },
    clientName: { type: 'string', maxLength: 140 },
    clientDocument: { type: 'string', maxLength: 40 },
    docDate: { type: 'string', maxLength: 40 },
    year: { type: 'string', maxLength: 10 },
    startDate: { type: 'string', maxLength: 40 },
    endDate: { type: 'string', maxLength: 40 },
    financialTerms: { type: 'string', maxLength: 1500 },
    keyClauses: { type: 'string', maxLength: 2500 },
    notes: { type: 'string', maxLength: 1500 },
    rawSummary: { type: 'string', maxLength: 4000 },
    aiEnabled: { type: 'boolean' },
  },
} as const;

export const libraryDocUpdateBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scope: { type: 'string', enum: ['individual', 'empresa'] },
    category: { type: 'string', enum: ['contrato', 'documento', 'imagem'] },
    title: { type: 'string', minLength: 1, maxLength: 180 },
    fileName: { type: 'string', maxLength: 160 },
    clientName: { type: 'string', maxLength: 140 },
    clientDocument: { type: 'string', maxLength: 40 },
    docDate: { type: 'string', maxLength: 40 },
    year: { type: 'string', maxLength: 10 },
    startDate: { type: 'string', maxLength: 40 },
    endDate: { type: 'string', maxLength: 40 },
    financialTerms: { type: 'string', maxLength: 1500 },
    keyClauses: { type: 'string', maxLength: 2500 },
    notes: { type: 'string', maxLength: 1500 },
    rawSummary: { type: 'string', maxLength: 4000 },
    aiEnabled: { type: 'boolean' },
  },
} as const;
