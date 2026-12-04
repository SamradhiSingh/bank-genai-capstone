// All configuration comes from environment variables (see .env.example). No secrets in code.
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(process.env.PORT, 3007),
  azure: {
    endpoint: (process.env.AZURE_OPENAI_ENDPOINT || '').replace(/\/+$/, ''),
    apiKey: process.env.AZURE_OPENAI_API_KEY || '',
    apiVersion: process.env.AZURE_OPENAI_API_VERSION || '2024-10-21',
    chatDeployment: process.env.AZURE_OPENAI_CHAT_DEPLOYMENT || '',
    embeddingDeployment: process.env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT || '',
    embeddingDimensions: num(process.env.EMBEDDING_DIMENSIONS, 1536),
    timeoutMs: num(process.env.AZURE_OPENAI_TIMEOUT_MS, 30000),
    maxRetries: num(process.env.AZURE_OPENAI_MAX_RETRIES, 3),
  },
  blob: {
    connectionString: process.env.AZURE_STORAGE_CONNECTION_STRING || '',
    container: process.env.AZURE_STORAGE_CONTAINER || 'bank-policies',
  },
  rag: {
    chunkSizeTokens: num(process.env.CHUNK_SIZE_TOKENS, 600),
    chunkOverlapTokens: num(process.env.CHUNK_OVERLAP_TOKENS, 80),
    topK: num(process.env.TOP_K, 4),
    similarityThreshold: num(process.env.SIMILARITY_THRESHOLD, 0.45),
    maxContextTokens: num(process.env.MAX_CONTEXT_TOKENS, 4000),
  },
  generation: {
    // defaults; each prompt template can set its own, and env overrides win
    temperature: process.env.TEMPERATURE === undefined ? undefined : num(process.env.TEMPERATURE),
    topP: process.env.TOP_P === undefined ? undefined : num(process.env.TOP_P),
    maxOutputTokens: process.env.MAX_OUTPUT_TOKENS === undefined ? undefined : num(process.env.MAX_OUTPUT_TOKENS),
  },
  limits: {
    maxInputChars: num(process.env.MAX_INPUT_CHARS, 2000),
    rateLimitPerMinute: num(process.env.AI_RATE_LIMIT_PER_MINUTE, 10),
  },
  // USD per 1M tokens for your deployed models (set from the Azure OpenAI pricing page)
  pricing: {
    inputPer1M: num(process.env.PRICE_INPUT_PER_1M_USD, 0.40),
    outputPer1M: num(process.env.PRICE_OUTPUT_PER_1M_USD, 1.60),
    embeddingPer1M: num(process.env.PRICE_EMBEDDING_PER_1M_USD, 0.02),
    usdToInr: num(process.env.USD_TO_INR, 85),
  },
  promptsDir: process.env.PROMPTS_DIR || new URL('../../../prompts', import.meta.url).pathname,
  accountServiceUrl: process.env.ACCOUNT_SERVICE_URL || 'http://localhost:3003',
  transactionServiceUrl: process.env.TRANSACTION_SERVICE_URL || 'http://localhost:3004',
};

export function assertAzureConfigured() {
  const a = config.azure;
  const missing = [['AZURE_OPENAI_ENDPOINT', a.endpoint], ['AZURE_OPENAI_API_KEY', a.apiKey], ['AZURE_OPENAI_CHAT_DEPLOYMENT', a.chatDeployment],
    ['AZURE_OPENAI_EMBEDDING_DEPLOYMENT', a.embeddingDeployment], ['AZURE_STORAGE_CONNECTION_STRING', config.blob.connectionString]].filter(([, v]) => !v).map(([k]) => k);
  return missing;
}

export function costUsd({ promptTokens = 0, completionTokens = 0, embeddingTokens = 0 }) {
  const p = config.pricing;
  return (promptTokens * p.inputPer1M + completionTokens * p.outputPer1M + embeddingTokens * p.embeddingPer1M) / 1e6;
}
