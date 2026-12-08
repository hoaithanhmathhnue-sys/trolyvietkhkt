import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  SYSTEM_INSTRUCTION,
  GEMINI_MODELS,
  AGENT_PLATFORM_MODELS,
  GEMINI_FALLBACK_MODELS,
  AGENT_PLATFORM_FALLBACK_MODELS,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_AGENT_PLATFORM_MODEL,
  isGemini3Or4,
  isLiteModel,
  AiProvider,
} from "../constants";
import { TitleAnalysisResult } from '../types';
import { apiKeyManager, normalizeGoogleAiApiKey } from './apiKeyManager';

export { ThinkingLevel };

// ═══════════════════════════════════════════════════════════
// SERVER PROXY STATUS (/api/gemini — giữ kho key ngầm 100%)
// ═══════════════════════════════════════════════════════════
export interface ServerProxyStatus {
  checked: boolean;
  available: boolean;
  keyCount: number;
}

let serverProxyStatus: ServerProxyStatus = {
  checked: false,
  available: false,
  keyCount: 0,
};

export const getServerProxyStatus = (): ServerProxyStatus => ({ ...serverProxyStatus });

export const checkServerProxyAvailable = async (force = false): Promise<ServerProxyStatus> => {
  if (serverProxyStatus.checked && !force) return { ...serverProxyStatus };
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    serverProxyStatus = { checked: true, available: false, keyCount: 0 };
    return { ...serverProxyStatus };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch('/api/gemini', {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        serverProxyStatus = {
          checked: true,
          available: Boolean(data?.available),
          keyCount: Number(data?.keyCount) || 0,
        };
      } else {
        serverProxyStatus = { checked: true, available: false, keyCount: 0 };
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    serverProxyStatus = { checked: true, available: false, keyCount: 0 };
  }
  return { ...serverProxyStatus };
};

// ═══════════════════════════════════════════════════════════
// CLIENT FACTORY DUY NHẤT (api.md §III)
// ═══════════════════════════════════════════════════════════
export const createGoogleAiClient = (apiKey: string, provider: AiProvider = 'gemini'): GoogleGenAI => {
  const cleanKey = normalizeGoogleAiApiKey(apiKey);
  if (provider === 'agent-platform') {
    return new GoogleGenAI({ vertexai: true, apiKey: cleanKey });
  }
  return new GoogleGenAI({ apiKey: cleanKey });
};

// ═══════════════════════════════════════════════════════════
// CẤU HÌNH SINH THEO DÒNG MODEL (api.md v5.0 §IV)
// - Gemini 4.x & 3.x (/^gemini-[34]/): TUYỆT ĐỐI không gửi temperature, topP, topK, thinkingBudget.
// - gemini-4-hydrogen / gemini-3.8-flash / gemini-3.6-flash: dùng thinkingLevel (MEDIUM cho chính, LOW cho phụ; KHÔNG dùng MINIMAL).
// - flash-lite: giữ mặc định (không gửi thinkingConfig) để nhanh nhất & ổn định nhất.
// ═══════════════════════════════════════════════════════════
const unavailableModels = new Set<string>();
const noThinkingModels = new Set<string>();
const modelCacheKey = (model: string, provider: AiProvider) => `${provider}:${model}`;

const isThinkingConfigError = (error: any): boolean => {
  const msg = String(error?.message || '').toLowerCase();
  return msg.includes('thinking') || msg.includes('thinkinglevel') || msg.includes('thinking_config');
};

export const getGeminiGenerationConfig = (
  model: string,
  extraConfig: any = {},
  options: { provider?: AiProvider; thinkingLevel?: ThinkingLevel; omitThinkingConfig?: boolean } = {}
) => {
  const config = { ...extraConfig };
  const provider = options.provider ?? 'gemini';

  if (isGemini3Or4(model)) {
    delete config.temperature;
    delete config.topP;
    delete config.topK;
    delete config.thinkingConfig;

    const thinkingAllowed = !options.omitThinkingConfig && !noThinkingModels.has(modelCacheKey(model, provider));
    if (thinkingAllowed && provider === 'gemini' && !isLiteModel(model) && options.thinkingLevel) {
      const safeLevel = options.thinkingLevel === ThinkingLevel.MINIMAL ? ThinkingLevel.LOW : options.thinkingLevel;
      config.thinkingConfig = { thinkingLevel: safeLevel };
    }
  } else {
    config.temperature = config.temperature ?? 0.5;
    config.topK = config.topK ?? 64;
    config.topP = config.topP ?? 0.95;
    if (provider === 'agent-platform' || options.omitThinkingConfig || isLiteModel(model)) {
      delete config.thinkingConfig;
    }
  }
  return config;
};

// ═══════════════════════════════════════════════════════════
// PHÂN LOẠI LỖI CHUẨN v5.0 (api.md §II)
// ═══════════════════════════════════════════════════════════
const getErrorStatusCode = (error: any): number | undefined => {
  const direct = Number(error?.status ?? error?.httpCode ?? error?.code);
  if (Number.isInteger(direct) && direct >= 100 && direct < 600) return direct;
  const msg = String(error?.message || '');
  const match = msg.match(/"code"\s*:\s*(\d{3})/) || msg.match(/got status:\s*(\d{3})/i) || msg.match(/^\s*\[?(\d{3})\b/);
  return match ? Number(match[1]) : undefined;
};

export const extractRetryDelaySeconds = (error: any): number | undefined => {
  const raw = `${error?.message || ''} ${(() => { try { return JSON.stringify(error || {}); } catch { return ''; } })()}`;
  const m1 = raw.match(/retry\s+in\s+([\d.]+)\s*s/i);
  if (m1) return Math.ceil(Number(m1[1]));
  const m2 = raw.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i);
  if (m2) return Math.ceil(Number(m2[1]));
  return undefined;
};

export const isPerMinuteRateLimit = (error: any): boolean => {
  const raw = `${error?.message || ''} ${(() => { try { return JSON.stringify(error || {}); } catch { return ''; } })()}`.toLowerCase();
  if (raw.includes('perday') || raw.includes('per_day') || raw.includes('daily') || raw.includes('limit: 0')) return false;
  if (raw.includes('perminute') || raw.includes('per_minute') || raw.includes('requests per minute') || raw.includes('tokens per minute')) {
    return true;
  }
  const delaySec = extractRetryDelaySeconds(error);
  return delaySec !== undefined && delaySec > 0 && delaySec <= 90;
};

export const parseApiError = (error: any): string => {
  const rawMessage = typeof error === 'string' ? error : String(error?.message || error || '');
  const lower = rawMessage.toLowerCase();
  const status = getErrorStatusCode(error);
  let serialized = '';
  try { serialized = JSON.stringify(error || {}).toLowerCase(); } catch { /* ignore */ }
  const combined = `${lower} ${serialized}`;

  if (status === 504 || combined.includes('deadline_exceeded') || combined.includes('gateway timeout') || combined.includes('timeout')) {
    return 'TRANSIENT_SERVER_ERROR';
  }
  if (
    status === 401 ||
    /api_key_invalid|api key not valid|api_key_expired|api key expired|invalid api key|api key not found|unauthenticated/i.test(combined)
  ) {
    return 'INVALID_API_KEY';
  }
  if (status === 429 || combined.includes('resource_exhausted') || combined.includes('quota')) {
    return isPerMinuteRateLimit(error) ? 'RATE_LIMIT' : 'QUOTA_EXCEEDED';
  }
  if (combined.includes('rate limit') || combined.includes('too many requests')) {
    return 'RATE_LIMIT';
  }
  if (status === 403 || combined.includes('permission_denied') || combined.includes('api_key_service_blocked')) {
    return 'PERMISSION_DENIED';
  }
  if (status === 404 || combined.includes('not_found') || combined.includes('is not found') || combined.includes('not supported for generatecontent')) {
    return 'NOT_FOUND';
  }
  if (status === 503 || combined.includes('unavailable') || combined.includes('overloaded') || combined.includes('high demand') || combined.includes('try again later')) {
    return 'MODEL_OVERLOADED';
  }
  if (
    status === 500 || status === 502 ||
    combined.includes('"status":"internal"') || combined.includes('bad gateway') ||
    combined.includes('failed to fetch') || combined.includes('fetch failed') ||
    combined.includes('networkerror') || combined.includes('econnreset')
  ) {
    return 'TRANSIENT_SERVER_ERROR';
  }
  if (status === 400 || combined.includes('invalid_argument')) {
    return 'INVALID_ARGUMENT';
  }
  if (/network|err_|connection/i.test(lower)) {
    return 'NETWORK_ERROR';
  }
  return 'UNKNOWN';
};

export const getFriendlyErrorMessage = (error: any): { type: string; title: string; message: string; suggestions: string[] } => {
  const errorType = parseApiError(error);
  const stats = apiKeyManager.getKeyStats('gemini');

  switch (errorType) {
    case 'QUOTA_EXCEEDED':
      return {
        type: 'quota',
        title: '⚠️ Đã hết quota trên tất cả key và model hiện có',
        message: stats.total <= 1
          ? 'API key hiện tại đã hết hạn mức trên tất cả 6 model miễn phí. Hãy thêm 2–5 API key từ các Gmail khác nhau để app tự động xoay vòng không gián đoạn.'
          : `Tất cả ${stats.total} API key trong kho đều đã hết hạn mức (hoặc đang tạm nghỉ) trên các model miễn phí.`,
        suggestions: [
          '🔑 Mở Cài đặt API Key → dán cùng lúc 2–5 API key từ nhiều Gmail khác nhau vào Kho Xoay Vòng (mỗi key × 6 model = 6 nguồn quota độc lập)',
          '⏰ Đợi vài phút (nếu hết hạn mức phút RPM) hoặc đến 14h–15h giờ VN khi quota ngày được reset',
          '💾 Bấm "Lưu phiên" ở thanh bên trái để giữ nguyên toàn bộ đề tài đang viết'
        ]
      };

    case 'RATE_LIMIT':
      return {
        type: 'rate_limit',
        title: '🚦 Vượt giới hạn tốc độ gửi yêu cầu (RPM)',
        message: 'Các API key đang gửi quá nhiều yêu cầu trong 1 phút. Hạn mức sẽ tự mở lại sau khoảng 30–60 giây.',
        suggestions: [
          '⏳ Đợi 30–60 giây rồi bấm "Thử lại"',
          '🔑 Dán thêm 2–3 API key dự phòng trong Cài đặt để app tự xoay key khi cao điểm',
          '🔄 Không bấm nút nhiều lần liên tiếp'
        ]
      };

    case 'INVALID_API_KEY':
      return {
        type: 'auth',
        title: '🔐 API Key không hợp lệ hoặc đã hết hạn',
        message: 'Google từ chối API Key này (sai, đã bị xoá/thu hồi hoặc hết hạn).',
        suggestions: [
          '🔑 Mở Cài đặt → bấm "Kiểm tra tất cả" để lọc bỏ key lỗi và dán key mới',
          '🔄 Key AI Studio dùng cho "Gemini API"; key Google Cloud Express dùng cho "Agent Platform API"',
          '📋 Đảm bảo copy đầy đủ API Key (AIza... hoặc AQ...), không thừa/thiếu ký tự'
        ]
      };

    case 'PERMISSION_DENIED':
      return {
        type: 'permission',
        title: '🚫 API Key không có quyền truy cập',
        message: 'Key hợp lệ nhưng bị từ chối quyền (403). Có thể do key giới hạn domain/IP hoặc dự án chưa bật API tương ứng.',
        suggestions: [
          '🌐 Trong Google Cloud Console → Credentials, gỡ giới hạn "Application restrictions"',
          '🧩 Bật "Generative Language API" (Gemini) hoặc "Agent Platform API"',
          '🔑 Hoặc dán thêm key từ tài khoản Gmail khác vào Kho Xoay Vòng'
        ]
      };

    case 'NETWORK_ERROR':
      return {
        type: 'network',
        title: '🌐 Lỗi kết nối mạng',
        message: 'Không thể kết nối đến máy chủ Google AI. Hãy kiểm tra kết nối internet của bạn.',
        suggestions: [
          '📶 Kiểm tra kết nối WiFi/Internet',
          '🔄 Bấm "Thử lại" hoặc làm mới trang (F5)',
          '🌍 Thử đổi mạng (một số mạng chặn googleapis.com)'
        ]
      };

    case 'INVALID_ARGUMENT':
      return {
        type: 'invalid_argument',
        title: '❌ Yêu cầu không hợp lệ (400)',
        message: 'Máy chủ AI từ chối tham số của yêu cầu (có thể do tài liệu đính kèm quá dài hoặc model không nhận cấu hình).',
        suggestions: [
          '🔄 Chọn model mặc định Gemini 4 Hydrogen trong Cài đặt rồi thử lại',
          '✂️ Rút bớt tài liệu tham khảo nếu đã tải lên quá nhiều'
        ]
      };

    case 'NOT_FOUND':
      return {
        type: 'not_found',
        title: '🔍 Model không khả dụng (404)',
        message: 'Model AI đang được gọi không tồn tại hoặc không khả dụng trên dịch vụ hiện tại.',
        suggestions: ['🔄 Chọn Gemini 4 Hydrogen hoặc Gemini 3.8 Flash trong Cài đặt']
      };

    case 'MODEL_OVERLOADED':
    case 'TRANSIENT_SERVER_ERROR':
      return {
        type: 'server_error',
        title: '⚡ Máy chủ AI đang quá tải tạm thời',
        message: 'Các model Google Gemini đang quá tải tạm thời. Đây là lỗi từ phía Google, API key của bạn vẫn bình thường.',
        suggestions: [
          '🔄 Đợi vài chục giây rồi bấm "Thử lại" — nội dung đã viết vẫn được giữ nguyên',
          '⚡ Chọn model siêu nhanh Gemini 3.5 Flash-Lite trong Cài đặt'
        ]
      };

    default:
      return {
        type: 'unknown',
        title: '❌ Đã xảy ra lỗi',
        message: (typeof error === 'string' ? error : error?.message) || 'Có lỗi không xác định xảy ra khi gọi AI.',
        suggestions: [
          '🔄 Bấm "Thử lại" hoặc làm mới trang',
          '🔑 Kiểm tra Kho API Key trong Cài đặt',
          '⏰ Đợi một lúc rồi thử lại'
        ]
      };
  }
};

// ═══════════════════════════════════════════════════════════
// CẤU HÌNH PHIÊN & CALLBACK THÔNG BÁO XOAY KEY / MODEL
// ═══════════════════════════════════════════════════════════
let currentApiKey: string | null = null;
let currentSelectedModel: string | null = null;
let currentProvider: AiProvider | null = null;

export type ModelFallbackEvent =
  | { type: 'switch'; label: string; from: string; to: string; reason: string }
  | { type: 'notice'; label: string; message: string }
  | { type: 'done'; label: string };

let modelFallbackListener: ((event: ModelFallbackEvent) => void) | null = null;
let keyChangedListener: ((newKey: string, provider: AiProvider) => void) | null = null;

export const setModelFallbackListener = (listener: ((event: ModelFallbackEvent) => void) | null) => {
  modelFallbackListener = listener;
};

export const setOnKeyChanged = (listener: ((newKey: string, provider: AiProvider) => void) | null) => {
  keyChangedListener = listener;
};

const emitFallbackEvent = (event: ModelFallbackEvent) => {
  try {
    modelFallbackListener?.(event);
  } catch (e) {
    console.warn('Lỗi trong listener fallback:', e);
  }
};

const emitKeyChanged = (newKey: string, provider: AiProvider) => {
  if (!newKey) return;
  try {
    keyChangedListener?.(newKey, provider);
  } catch (e) {
    console.warn('Lỗi trong listener keyChanged:', e);
  }
};

export const initializeGeminiChat = (apiKey: string, selectedModel?: string, provider?: AiProvider) => {
  const activeProvider = provider || apiKeyManager.getProvider();
  if (currentApiKey !== apiKey || currentProvider !== activeProvider) {
    unavailableModels.clear();
  }
  currentApiKey = apiKey || null;
  currentProvider = activeProvider;
  currentSelectedModel = selectedModel || (activeProvider === 'agent-platform' ? DEFAULT_AGENT_PLATFORM_MODEL : DEFAULT_GEMINI_MODEL);
};

export const getOrderedModels = (selectedModel?: string | null, provider: AiProvider = 'gemini'): string[] => {
  const allowed: readonly string[] = provider === 'agent-platform' ? AGENT_PLATFORM_MODELS : GEMINI_MODELS;
  const fallbackList: readonly string[] = provider === 'agent-platform' ? AGENT_PLATFORM_FALLBACK_MODELS : GEMINI_FALLBACK_MODELS;
  const preferred = selectedModel && allowed.includes(selectedModel) ? selectedModel : fallbackList[0];

  const ordered = [preferred, ...fallbackList.filter(m => m !== preferred)];
  const available = ordered.filter(m => !unavailableModels.has(modelCacheKey(m, provider)));
  return available.length > 0 ? available : ordered;
};

const isModelAvailabilityError = (errorType: string, provider: AiProvider): boolean => {
  if (
    errorType === 'MODEL_OVERLOADED' ||
    errorType === 'TRANSIENT_SERVER_ERROR' ||
    errorType === 'NOT_FOUND' ||
    errorType === 'NETWORK_ERROR'
  ) {
    return true;
  }
  if (provider === 'agent-platform' && errorType === 'PERMISSION_DENIED') {
    return true;
  }
  return false;
};

const sanitizeAIOutput = (text: string): string => {
  let clean = text;
  clean = clean.replace(/<br\s*\/?>/gi, '\n');
  clean = clean.replace(/<\/?(p|div|span|b|i|em|strong|u|s|del|ins|mark|sub|sup|small|big|center)(\s[^>]*)?>/gi, '');
  return clean;
};

export class PartialStreamError extends Error {
  partialText: string;
  cause: any;
  constructor(cause: any, partialText: string) {
    super(cause?.message || String(cause));
    this.name = 'PartialStreamError';
    this.partialText = partialText;
    this.cause = cause;
    (this as any).status = cause?.status;
  }
}

const FALLBACK_REASON_TEXT: Record<string, string> = {
  QUOTA_EXCEEDED: 'hết hạn mức quota',
  RATE_LIMIT: 'chạm giới hạn tốc độ (RPM)',
  MODEL_OVERLOADED: 'đang quá tải',
  TRANSIENT_SERVER_ERROR: 'đang bận tạm thời',
  NOT_FOUND: 'không khả dụng',
  PERMISSION_DENIED: 'không có quyền truy cập',
  NETWORK_ERROR: 'lỗi kết nối tạm thời',
};

const MAX_AUTO_WAIT_RPM_MS = 35_000;
const FIRST_CHUNK_TIMEOUT_MS = 90_000;
const INTER_CHUNK_TIMEOUT_MS = 60_000;
const TOTAL_STREAM_TIMEOUT_MS = 600_000;
const MAX_CONTINUATION_ROUNDS = 2;
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const createTimeout = (
  ms: number,
  label: string,
  onTimeout?: () => void
): { promise: Promise<never>; clear: () => void } => {
  let timerId: ReturnType<typeof setTimeout>;
  const promise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => {
      try { onTimeout?.(); } catch { /* ignore */ }
      reject(new Error(`⏰ Timeout: ${label} (${Math.round(ms / 1000)}s). Vui lòng thử lại.`));
    }, ms);
  });
  return { promise, clear: () => clearTimeout(timerId) };
};

const isToolsConfigError = (error: any): boolean => {
  const msg = String(error?.message || '').toLowerCase();
  return msg.includes('tool') || msg.includes('google_search') || msg.includes('googlesearch');
};

const shouldAutoContinueOutput = (text: string, finishReason?: string): boolean => {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  const reason = (finishReason || '').toUpperCase();
  if (reason === 'MAX_TOKENS' || reason === 'LENGTH') return true;
  if (reason && reason !== 'STOP' && reason !== 'FINISH_REASON_UNSPECIFIED') return false;

  const fenceMatches = trimmed.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) return true;

  const lastLine = trimmed.split(/\r?\n/).filter(l => l.trim().length > 0).pop()?.trim() || '';
  if (/^\|[\s\-:|]+$/.test(lastLine)) return true;
  if (lastLine.startsWith('|') && !lastLine.endsWith('|')) return true;
  if (/[,;:(\[-–—]$/.test(lastLine)) return true;
  if (!reason && trimmed.length >= 250 && !/[.!?…"”»)\]*]$/.test(lastLine)) return true;

  return false;
};

const computeContinuationDelta = (existing: string, continuation: string): string => {
  if (!continuation) return '';
  const cleanCont = continuation.replace(/^\s*(?:tiếp tục|phần tiếp theo)[:\-\s]*/i, '');
  if (!cleanCont) return '';
  const maxOverlap = Math.min(160, existing.length, cleanCont.length);
  for (let len = maxOverlap; len >= 8; len--) {
    if (existing.endsWith(cleanCont.slice(0, len))) {
      return cleanCont.slice(len);
    }
  }
  const needsSpace =
    existing.length > 0 &&
    !/[\s\n]$/.test(existing) &&
    !/^[\s\n.,;:!?)\]}]/.test(cleanCont);
  return needsSpace ? ` ${cleanCont}` : cleanCont;
};

const getSoonestCooldownAcrossModels = (models: string[]): number | null => {
  let soonest: number | null = null;
  for (const m of models) {
    const cd = apiKeyManager.getSoonestCooldownMs(m, 'gemini');
    if (cd !== null && cd > 0 && (soonest === null || cd < soonest)) {
      soonest = cd;
    }
  }
  return soonest;
};

// ═══════════════════════════════════════════════════════════
// SERVER PROXY HELPERS (/api/gemini)
// ═══════════════════════════════════════════════════════════
const buildProxyBody = (model: string, contents: any, config: any, stream: boolean) => {
  const normalizedContents = typeof contents === 'string'
    ? [{ role: 'user', parts: [{ text: contents }] }]
    : Array.isArray(contents)
      ? contents
      : [contents];
  const { systemInstruction, tools, abortSignal: _abortSignal, httpOptions: _httpOptions, ...generationConfig } = config || {};
  void _abortSignal;
  void _httpOptions;
  return {
    model,
    contents: normalizedContents,
    ...(systemInstruction ? { systemInstruction } : {}),
    ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
    generationConfig,
    stream,
  };
};

const extractTextFromRestPayload = (data: any): string => {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p: any) => p && typeof p.text === 'string' && !p.thought)
    .map((p: any) => p.text)
    .join('');
};

const callServerProxyGenerateContent = async (model: string, contents: any, config: any): Promise<{ text: string }> => {
  const res = await fetch('/api/gemini', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildProxyBody(model, contents, config, false)),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err: any = new Error(errText || `Server proxy got status: ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return { text: extractTextFromRestPayload(data) };
};

const callServerProxyStream = async (
  model: string,
  contents: any,
  config: any,
  onChunk: (text: string) => void
): Promise<{ text: string; finishReason?: string }> => {
  const attemptAbort = new AbortController();
  const connectTimeout = createTimeout(FIRST_CHUNK_TIMEOUT_MS, `Kết nối Server Proxy tới ${model}`, () => attemptAbort.abort());
  let res: Response;
  try {
    res = await Promise.race([
      fetch('/api/gemini', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildProxyBody(model, contents, config, true)),
        signal: attemptAbort.signal,
      }),
      connectTimeout.promise,
    ]);
  } finally {
    connectTimeout.clear();
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err: any = new Error(errText || `Server proxy got status: ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (!res.body) throw new Error('Server proxy không trả về luồng dữ liệu.');

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullResponse = '';
  let receivedFirstChunk = false;
  let finishReason: string | undefined;
  const totalTimeout = createTimeout(TOTAL_STREAM_TIMEOUT_MS, `Tổng thời gian stream từ ${model}`, () => attemptAbort.abort());

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const jsonStr = line.slice(5).trim();
    if (!jsonStr || jsonStr === '[DONE]') return;
    try {
      const parsed = JSON.parse(jsonStr);
      const reason = parsed?.candidates?.[0]?.finishReason;
      if (reason) finishReason = String(reason);
      const text = extractTextFromRestPayload(parsed);
      if (text) {
        receivedFirstChunk = true;
        const cleanText = sanitizeAIOutput(text);
        onChunk(cleanText);
        fullResponse += cleanText;
      }
    } catch {
      // Bỏ qua frame SSE không đầy đủ
    }
  };

  try {
    while (true) {
      const timeoutMs = receivedFirstChunk ? INTER_CHUNK_TIMEOUT_MS : FIRST_CHUNK_TIMEOUT_MS;
      const chunkTimeout = createTimeout(timeoutMs, `Chờ phản hồi từ ${model}`, () => attemptAbort.abort());
      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await Promise.race([reader.read(), chunkTimeout.promise, totalTimeout.promise]);
      } finally {
        chunkTimeout.clear();
      }
      if (readResult.done) break;
      buffer += decoder.decode(readResult.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        processLine(rawLine);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const rawLine of buffer.split(/\r?\n/)) {
        processLine(rawLine);
      }
    }
  } finally {
    totalTimeout.clear();
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return { text: fullResponse, finishReason };
};

// Lấy danh sách key ứng viên theo provider & model
const resolveCandidateKeys = (model: string, provider: AiProvider, preferredKey?: string | null): string[] => {
  if (provider === 'agent-platform') {
    const key = preferredKey || (currentProvider === 'agent-platform' ? currentApiKey : null) || apiKeyManager.getAgentPlatformKey();
    return key ? [key] : [];
  }
  const activePref = preferredKey || (currentProvider === 'gemini' ? currentApiKey : null) || undefined;
  const poolKeys = apiKeyManager.getAvailableKeysForModel(model, activePref, 'gemini');
  if (poolKeys.length > 0) return poolKeys;
  if (activePref && !apiKeyManager.getAllKeys('gemini').some(k => k.key === activePref)) {
    return [activePref];
  }
  return [];
};

// ═══════════════════════════════════════════════════════════
// CƠ CHẾ XOAY VÒNG 2 TẦNG (MULTI-KEY × MULTI-MODEL) + PROXY + RPM WAIT
// ═══════════════════════════════════════════════════════════
const streamWithFallback = async (
  message: string,
  onChunk: (text: string) => void,
  options: { useSearch: boolean; thinkingLevel: ThinkingLevel; model?: string; provider?: AiProvider; label: string }
): Promise<string> => {
  const provider = options.provider || currentProvider || apiKeyManager.getProvider();
  const selectedModel = options.model || currentSelectedModel || (provider === 'agent-platform' ? DEFAULT_AGENT_PLATFORM_MODEL : DEFAULT_GEMINI_MODEL);
  const useSearch = options.useSearch && provider === 'gemini';

  if (provider === 'gemini' && !serverProxyStatus.checked) {
    await checkServerProxyAvailable();
  }

  const hasClientKey = provider === 'agent-platform'
    ? Boolean((currentProvider === 'agent-platform' && currentApiKey) || apiKeyManager.getAgentPlatformKey())
    : Boolean(apiKeyManager.getAllKeys('gemini').length > 0 || (currentProvider === 'gemini' && currentApiKey));

  if (!hasClientKey && !(provider === 'gemini' && serverProxyStatus.available)) {
    throw new Error("Không có API Key. Vui lòng nhập API key trong phần Cài đặt.");
  }

  const executeSingleTurn = async (
    requestContents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
    turnOnChunk: (text: string) => void,
    turnUseSearch: boolean,
    turnLabel: string
  ): Promise<{ text: string; finishReason?: string }> => {
    const modelsToTry = getOrderedModels(selectedModel, provider);
    let lastError: any = null;
    let preferredKey = currentProvider === provider ? currentApiKey : null;

    console.log(`🚀 [${turnLabel}] (${provider}, thinking ${options.thinkingLevel}${turnUseSearch ? ', search' : ''}) thử ${modelsToTry.length} model: ${modelsToTry.join(' → ')}`);

    for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
      const model = modelsToTry[mIdx];
      const keysForModel = resolveCandidateKeys(model, provider, preferredKey);
      let modelFailedByAvailability = false;

      // Tầng 1: Thử lần lượt tất cả key khả dụng trên CÙNG model (giữ chất lượng cao nhất)
      for (let kIdx = 0; kIdx < keysForModel.length; kIdx++) {
        const keyToUse = keysForModel[kIdx];
        let retriedWithoutThinking = false;
        let retriedWithoutTools = false;

        while (true) {
          let fullResponse = "";
          let finishReason: string | undefined;
          const attemptAbort = new AbortController();
          try {
            const ai = createGoogleAiClient(keyToUse, provider);
            const config = getGeminiGenerationConfig(
              model,
              {
                systemInstruction: SYSTEM_INSTRUCTION,
                maxOutputTokens: 65536,
                ...(turnUseSearch && !retriedWithoutTools ? { tools: [{ googleSearch: {} }] } : {}),
              },
              { provider, thinkingLevel: options.thinkingLevel, omitThinkingConfig: retriedWithoutThinking }
            );

            const connectTimeout = createTimeout(FIRST_CHUNK_TIMEOUT_MS, `Kết nối tới ${model}`, () => attemptAbort.abort());
            let response: any;
            try {
              response = await Promise.race([
                ai.models.generateContentStream({
                  model,
                  contents: requestContents,
                  config: { ...config, abortSignal: attemptAbort.signal },
                }),
                connectTimeout.promise,
              ]);
            } finally {
              connectTimeout.clear();
            }

            let receivedFirstChunk = false;
            const totalTimeout = createTimeout(TOTAL_STREAM_TIMEOUT_MS, `Tổng thời gian stream từ ${model}`, () => attemptAbort.abort());
            try {
              const iterator = response[Symbol.asyncIterator]();
              while (true) {
                const timeoutMs = receivedFirstChunk ? INTER_CHUNK_TIMEOUT_MS : FIRST_CHUNK_TIMEOUT_MS;
                const chunkTimeout = createTimeout(timeoutMs, `Chờ phản hồi từ ${model}`, () => attemptAbort.abort());
                let chunkResult: IteratorResult<any>;
                try {
                  chunkResult = await Promise.race([iterator.next(), chunkTimeout.promise, totalTimeout.promise]);
                } finally {
                  chunkTimeout.clear();
                }
                if (chunkResult.done) break;
                const chunk = chunkResult.value;
                const reason = chunk?.candidates?.[0]?.finishReason;
                if (reason) finishReason = String(reason);
                if (chunk?.text) {
                  receivedFirstChunk = true;
                  const cleanText = sanitizeAIOutput(chunk.text);
                  turnOnChunk(cleanText);
                  fullResponse += cleanText;
                }
              }
            } finally {
              totalTimeout.clear();
            }

            if (!fullResponse.trim()) {
              throw new Error('AI không trả về nội dung (phản hồi rỗng).');
            }

            if (provider === 'gemini' && keyToUse !== currentApiKey) {
              currentApiKey = keyToUse;
              currentProvider = provider;
              emitKeyChanged(keyToUse, provider);
            }
            console.log(`✅ [${turnLabel}] Thành công với ${model} (${apiKeyManager.maskKey(keyToUse)}), ${fullResponse.length} ký tự (finishReason=${finishReason || 'N/A'})`);
            return { text: fullResponse, finishReason };
          } catch (error: any) {
            lastError = error;
            console.error(`❌ [${turnLabel}] ${model} (${apiKeyManager.maskKey(keyToUse)}) thất bại:`, error?.message || error);

            // Đã stream ra một phần: dừng và trả về phần đã có để tránh nhân đôi nội dung
            if (fullResponse.length > 0) {
              throw new PartialStreamError(error, fullResponse);
            }

            const errorType = parseApiError(error);
            const cacheK = modelCacheKey(model, provider);

            // 400 liên quan thinkingConfig → thử lại đúng key + model không kèm thinkingConfig
            if (errorType === 'INVALID_ARGUMENT' && isThinkingConfigError(error) && !retriedWithoutThinking && !noThinkingModels.has(cacheK)) {
              noThinkingModels.add(cacheK);
              retriedWithoutThinking = true;
              continue;
            }
            // Lỗi tools / Google Search Grounding trên Free Tier → thử lại không kèm tools
            if (
              turnUseSearch &&
              !retriedWithoutTools &&
              (isToolsConfigError(error) || errorType === 'PERMISSION_DENIED' || errorType === 'INVALID_ARGUMENT')
            ) {
              retriedWithoutTools = true;
              continue;
            }

            // Lỗi quá tải / máy chủ / 404 / mạng → KHÔNG phạt key, chuyển ngay sang model dự phòng kế tiếp
            if (isModelAvailabilityError(errorType, provider)) {
              if (errorType === 'NOT_FOUND') unavailableModels.add(cacheK);
              modelFailedByAvailability = true;
              break;
            }

            // Lỗi quota / rate limit / key sai / quyền trên Gemini API → đánh dấu cặp (key, model) và xoay key kế tiếp
            if (
              provider === 'gemini' &&
              (errorType === 'QUOTA_EXCEEDED' || errorType === 'RATE_LIMIT' || errorType === 'INVALID_API_KEY' || errorType === 'PERMISSION_DENIED')
            ) {
              if (errorType === 'QUOTA_EXCEEDED' || errorType === 'RATE_LIMIT') {
                apiKeyManager.markKeyModelQuotaError(keyToUse, model, errorType, {
                  isPerMinute: isPerMinuteRateLimit(error),
                  retryDelaySec: extractRetryDelaySeconds(error),
                  provider: 'gemini',
                });
              } else {
                apiKeyManager.markKeyError(keyToUse, errorType, 'gemini', model);
              }

              const nextKey = keysForModel[kIdx + 1];
              if (nextKey) {
                preferredKey = nextKey;
                emitFallbackEvent({
                  type: 'notice',
                  label: turnLabel,
                  message: `🔑 Key ${apiKeyManager.maskKey(keyToUse)} ${FALLBACK_REASON_TEXT[errorType] || 'gặp lỗi'} trên ${model} — tự động xoay sang key dự phòng (${kIdx + 2}/${keysForModel.length})...`,
                });
              }
              break;
            }

            // Agent Platform bị 429 trên model hiện tại → thử model fallback kế tiếp
            if (provider === 'agent-platform' && (errorType === 'QUOTA_EXCEEDED' || errorType === 'RATE_LIMIT')) {
              modelFailedByAvailability = true;
              break;
            }

            throw error;
          }
        }

        if (modelFailedByAvailability) break;
      }

      // Tầng 3: Fallback sang Server Proxy (/api/gemini) nếu bật
      if (!modelFailedByAvailability && provider === 'gemini' && serverProxyStatus.available) {
        let proxyAccumulated = '';
        try {
          if (hasClientKey) {
            emitFallbackEvent({
              type: 'notice',
              label: turnLabel,
              message: `🛡️ Đang dùng kho key dự phòng bảo mật trên máy chủ (${model})...`,
            });
          }
          const config = getGeminiGenerationConfig(
            model,
            {
              systemInstruction: SYSTEM_INSTRUCTION,
              maxOutputTokens: 65536,
              ...(turnUseSearch ? { tools: [{ googleSearch: {} }] } : {}),
            },
            { provider: 'gemini', thinkingLevel: options.thinkingLevel }
          );
          const proxyRes = await callServerProxyStream(
            model,
            requestContents,
            config,
            (chunk) => {
              proxyAccumulated += chunk;
              turnOnChunk(chunk);
            }
          );
          if (proxyRes.text.trim()) {
            console.log(`✅ [${turnLabel}] Thành công qua Server Proxy (${model}), ${proxyRes.text.length} ký tự (finishReason=${proxyRes.finishReason || 'N/A'})`);
            return proxyRes;
          }
        } catch (proxyError: any) {
          if (proxyAccumulated.length > 0) {
            throw new PartialStreamError(proxyError, proxyAccumulated);
          }
          lastError = proxyError;
          const pType = parseApiError(proxyError);
          if (pType === 'NOT_FOUND') unavailableModels.add(modelCacheKey(model, provider));
          console.warn(`⚠️ [${turnLabel}] Server Proxy (${model}) thất bại (${pType}):`, proxyError?.message || proxyError);
        }
      }

      // Tầng 2: Chuyển sang model Free Tier tiếp theo
      const nextModel = modelsToTry[mIdx + 1];
      if (nextModel) {
        const reasonKey = lastError ? parseApiError(lastError) : 'QUOTA_EXCEEDED';
        emitFallbackEvent({
          type: 'switch',
          label: turnLabel,
          from: model,
          to: nextModel,
          reason: FALLBACK_REASON_TEXT[reasonKey] || 'tạm hết lượt',
        });
      }
    }

    throw lastError || new Error("Tất cả API key và model đều tạm không khả dụng. Vui lòng thêm key mới hoặc thử lại sau.");
  };

  const executeWithRpmWait = async (
    requestContents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
    turnOnChunk: (text: string) => void,
    turnUseSearch: boolean,
    turnLabel: string
  ): Promise<{ text: string; finishReason?: string }> => {
    try {
      return await executeSingleTurn(requestContents, turnOnChunk, turnUseSearch, turnLabel);
    } catch (firstError: any) {
      if (firstError instanceof PartialStreamError) throw firstError;
      // Tầng 4: Chờ ngắn có đếm ngược nếu chỉ dính giới hạn RPM ngắn (<= 35s)
      const errType = parseApiError(firstError);
      if (provider === 'gemini' && (errType === 'RATE_LIMIT' || errType === 'QUOTA_EXCEEDED')) {
        const soonestMs = getSoonestCooldownAcrossModels(getOrderedModels(selectedModel, provider));
        if (soonestMs !== null && soonestMs > 0 && soonestMs <= MAX_AUTO_WAIT_RPM_MS) {
          const waitSec = Math.ceil(soonestMs / 1000);
          emitFallbackEvent({
            type: 'notice',
            label: turnLabel,
            message: `⏳ Đang chờ ${waitSec}s để giới hạn tốc độ (RPM) hồi phục rồi tự động thử lại...`,
          });
          await delay(soonestMs + 1000);
          return await executeSingleTurn(requestContents, turnOnChunk, turnUseSearch, turnLabel);
        }
      }
      throw firstError;
    }
  };

  try {
    const baseContents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [
      { role: 'user', parts: [{ text: message }] },
    ];
    let { text: combinedText, finishReason } = await executeWithRpmWait(
      baseContents,
      onChunk,
      useSearch,
      options.label
    );

    // Tự động viết tiếp liền mạch (tối đa 2 vòng) nếu Chương 4 / Kết luận bị cắt do MAX_TOKENS hoặc ngắt giữa câu/bảng
    for (let round = 1; round <= MAX_CONTINUATION_ROUNDS; round++) {
      if (!shouldAutoContinueOutput(combinedText, finishReason)) break;
      console.warn(`⚠️ [${options.label}] Nội dung bị cắt giữa chừng (finishReason=${finishReason || 'none'}), tự động viết tiếp vòng ${round}/${MAX_CONTINUATION_ROUNDS}...`);
      emitFallbackEvent({
        type: 'notice',
        label: options.label,
        message: `✍️ AI đang tự động viết tiếp cho trọn vẹn phần cuối (lượt ${round}/${MAX_CONTINUATION_ROUNDS})...`,
      });

      const tailExcerpt = combinedText.slice(-900);
      const contPrompt = `Nội dung của bạn ở lượt ngay trước vừa bị ngắt giữa chừng tại đoạn cuối sau:\n"""\n${tailExcerpt}\n"""\n\nHãy VIẾT TIẾP NGAY TỪ CHỖ BỊ DỪNG cho đến khi hoàn thiện trọn vẹn toàn bộ mục đang viết (bao gồm đầy đủ bảng biểu, Phần III Kết luận, Kiến nghị và Tài liệu tham khảo nếu mục này yêu cầu). KHÔNG lặp lại nội dung đã viết trước đó, không thêm lời chào hay lời giải thích.`;
      const contContents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [
        ...baseContents,
        { role: 'model', parts: [{ text: combinedText }] },
        { role: 'user', parts: [{ text: contPrompt }] },
      ];

      const OVERLAP_BUFFER_LEN = 160;
      let contRaw = '';
      let contFlushed = false;
      let contDeltaTotal = '';

      try {
        const contRes = await executeWithRpmWait(
          contContents,
          (piece) => {
            contRaw += piece;
            if (!contFlushed) {
              if (contRaw.length >= OVERLAP_BUFFER_LEN) {
                const delta = computeContinuationDelta(combinedText, contRaw);
                contFlushed = true;
                if (delta) {
                  contDeltaTotal += delta;
                  onChunk(delta);
                }
              }
            } else {
              contDeltaTotal += piece;
              onChunk(piece);
            }
          },
          false,
          `${options.label}:Continue${round}`
        );

        if (!contFlushed && contRaw.length > 0) {
          const delta = computeContinuationDelta(combinedText, contRaw);
          if (delta) {
            contDeltaTotal += delta;
            onChunk(delta);
          }
        }
        if (!contDeltaTotal.trim()) break;
        combinedText += contDeltaTotal;
        finishReason = contRes.finishReason;
      } catch (contErr: any) {
        console.warn(`⚠️ [${options.label}] Không thể tự viết tiếp vòng ${round}, giữ nguyên phần đã tạo:`, contErr?.message || contErr);
        break;
      }
    }

    return combinedText;
  } finally {
    emitFallbackEvent({ type: 'done', label: options.label });
  }
};

// Hàm generateContent không stream (dùng cho phân tích tài liệu, trích cấu trúc, phân tích đề tài) — dùng chung 2 tầng xoay key + fallback model
const generateContentWithResilience = async ({
  apiKey,
  contents,
  selectedModel,
  provider,
  label,
  thinkingLevel = ThinkingLevel.LOW,
  maxOutputTokens = 16384,
}: {
  apiKey?: string;
  contents: any;
  selectedModel?: string;
  provider?: AiProvider;
  label: string;
  thinkingLevel?: ThinkingLevel;
  maxOutputTokens?: number;
}): Promise<string> => {
  const activeProvider = provider || currentProvider || apiKeyManager.getProvider();
  const preferredModel = selectedModel || currentSelectedModel || (activeProvider === 'agent-platform' ? DEFAULT_AGENT_PLATFORM_MODEL : DEFAULT_GEMINI_MODEL);

  if (activeProvider === 'gemini' && !serverProxyStatus.checked) {
    await checkServerProxyAvailable();
  }

  const executePass = async (): Promise<string> => {
    const modelsToTry = getOrderedModels(preferredModel, activeProvider);
    let lastError: any = null;
    let preferredKey = apiKey || (currentProvider === activeProvider ? currentApiKey : null);

    for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
      const model = modelsToTry[mIdx];
      const keysForModel = resolveCandidateKeys(model, activeProvider, preferredKey);
      let modelFailedByAvailability = false;

      for (let kIdx = 0; kIdx < keysForModel.length; kIdx++) {
        const keyToUse = keysForModel[kIdx];
        let retriedWithoutThinking = false;

        while (true) {
          try {
            const ai = createGoogleAiClient(keyToUse, activeProvider);
            const config = getGeminiGenerationConfig(
              model,
              { maxOutputTokens },
              { provider: activeProvider, thinkingLevel, omitThinkingConfig: retriedWithoutThinking }
            );
            const response = await ai.models.generateContent({ model, contents, config });
            if (activeProvider === 'gemini' && keyToUse !== currentApiKey) {
              currentApiKey = keyToUse;
              currentProvider = activeProvider;
              emitKeyChanged(keyToUse, activeProvider);
            }
            return response.text || '';
          } catch (error: any) {
            lastError = error;
            const errorType = parseApiError(error);
            const cacheK = modelCacheKey(model, activeProvider);

            if (errorType === 'INVALID_ARGUMENT' && isThinkingConfigError(error) && !retriedWithoutThinking && !noThinkingModels.has(cacheK)) {
              noThinkingModels.add(cacheK);
              retriedWithoutThinking = true;
              continue;
            }
            if (isModelAvailabilityError(errorType, activeProvider)) {
              if (errorType === 'NOT_FOUND') unavailableModels.add(cacheK);
              modelFailedByAvailability = true;
              break;
            }
            if (
              activeProvider === 'gemini' &&
              (errorType === 'QUOTA_EXCEEDED' || errorType === 'RATE_LIMIT' || errorType === 'INVALID_API_KEY' || errorType === 'PERMISSION_DENIED')
            ) {
              if (errorType === 'QUOTA_EXCEEDED' || errorType === 'RATE_LIMIT') {
                apiKeyManager.markKeyModelQuotaError(keyToUse, model, errorType, {
                  isPerMinute: isPerMinuteRateLimit(error),
                  retryDelaySec: extractRetryDelaySeconds(error),
                  provider: 'gemini',
                });
              } else {
                apiKeyManager.markKeyError(keyToUse, errorType, 'gemini', model);
              }
              const nextKey = keysForModel[kIdx + 1];
              if (nextKey) preferredKey = nextKey;
              break;
            }
            if (activeProvider === 'agent-platform' && (errorType === 'QUOTA_EXCEEDED' || errorType === 'RATE_LIMIT')) {
              modelFailedByAvailability = true;
              break;
            }
            throw error;
          }
        }
        if (modelFailedByAvailability) break;
      }

      if (!modelFailedByAvailability && activeProvider === 'gemini' && serverProxyStatus.available) {
        try {
          const config = getGeminiGenerationConfig(model, { maxOutputTokens }, { provider: 'gemini', thinkingLevel });
          const proxyRes = await callServerProxyGenerateContent(model, contents, config);
          return proxyRes.text || '';
        } catch (proxyError: any) {
          lastError = proxyError;
          if (parseApiError(proxyError) === 'NOT_FOUND') unavailableModels.add(modelCacheKey(model, activeProvider));
        }
      }

      const nextModel = modelsToTry[mIdx + 1];
      if (nextModel) {
        const reasonKey = lastError ? parseApiError(lastError) : 'QUOTA_EXCEEDED';
        emitFallbackEvent({
          type: 'switch',
          label,
          from: model,
          to: nextModel,
          reason: FALLBACK_REASON_TEXT[reasonKey] || 'tạm hết lượt',
        });
      }
    }

    throw lastError || new Error('Tất cả API key và model đều tạm không khả dụng.');
  };

  try {
    try {
      return await executePass();
    } catch (firstError: any) {
      const errType = parseApiError(firstError);
      if (activeProvider === 'gemini' && (errType === 'RATE_LIMIT' || errType === 'QUOTA_EXCEEDED')) {
        const soonestMs = getSoonestCooldownAcrossModels(getOrderedModels(preferredModel, activeProvider));
        if (soonestMs !== null && soonestMs > 0 && soonestMs <= MAX_AUTO_WAIT_RPM_MS) {
          await delay(soonestMs + 1000);
          return await executePass();
        }
      }
      throw firstError;
    }
  } finally {
    emitFallbackEvent({ type: 'done', label });
  }
};

export interface StreamOptions {
  /** Mặc định: MEDIUM cho sendMessageStream (sinh chính), LOW cho sendSinglePromptStream (phụ trợ) */
  thinkingLevel?: ThinkingLevel;
}

/** Sinh nội dung chính của đề tài (dàn ý, chương); tắt Google Search Grounding để tránh lỗi 400/403/429 trên Free Tier. */
export const sendMessageStream = (
  message: string,
  onChunk: (text: string) => void,
  model?: string,
  provider?: AiProvider,
  options: StreamOptions = {}
): Promise<string> =>
  streamWithFallback(message, onChunk, {
    useSearch: false,
    thinkingLevel: options.thinkingLevel ?? ThinkingLevel.MEDIUM,
    model,
    provider,
    label: 'Chat',
  });

/** Gửi prompt đơn lẻ với streaming (phụ lục, gợi ý, sửa văn, đánh giá). */
export const sendSinglePromptStream = (
  message: string,
  onChunk: (text: string) => void,
  model?: string,
  provider?: AiProvider,
  options: StreamOptions = {}
): Promise<string> =>
  streamWithFallback(message, onChunk, {
    useSearch: false,
    thinkingLevel: options.thinkingLevel ?? ThinkingLevel.LOW,
    model,
    provider,
    label: 'SinglePrompt',
  });

export interface ApiKeyCheckResult {
  ok: boolean;
  workingModel?: string;
  errorType?: string;
  title: string;
  message: string;
}

/**
 * Kiểm tra ĐÚNG 1 API key đơn lẻ (KHÔNG xoay key, KHÔNG dùng proxy) trên model đang chọn.
 */
export const validateApiKey = async (
  apiKey: string,
  provider: AiProvider,
  preferredModel: string
): Promise<ApiKeyCheckResult> => {
  const cleanKey = normalizeGoogleAiApiKey(apiKey);
  const ai = createGoogleAiClient(cleanKey, provider);
  const model = preferredModel || (provider === 'agent-platform' ? DEFAULT_AGENT_PLATFORM_MODEL : DEFAULT_GEMINI_MODEL);

  let retriedWithoutThinking = false;
  while (true) {
    try {
      await ai.models.generateContent({
        model,
        contents: 'Trả lời đúng một từ: OK',
        config: getGeminiGenerationConfig(
          model,
          { maxOutputTokens: 32 },
          { provider, thinkingLevel: ThinkingLevel.LOW, omitThinkingConfig: retriedWithoutThinking }
        ),
      });
      return {
        ok: true,
        workingModel: model,
        title: 'Hoạt động tốt',
        message: `Key hoạt động tốt với model ${model}.`,
      };
    } catch (error: any) {
      const errorType = parseApiError(error);
      if (errorType === 'INVALID_ARGUMENT' && isThinkingConfigError(error) && !retriedWithoutThinking) {
        retriedWithoutThinking = true;
        continue;
      }
      const info = getFriendlyErrorMessage(error);
      return {
        ok: false,
        errorType,
        title: info.title,
        message: info.message,
      };
    }
  }
};

export const analyzeDocumentForSKKN = async (
  apiKey: string,
  documentContent: string,
  documentType: 'reference' | 'template',
  selectedModel?: string,
  provider: AiProvider = 'gemini'
): Promise<string> => {
  const truncatedContent = documentContent.substring(0, 20000);

  const prompt = documentType === 'reference'
    ? `Bạn là chuyên gia phân tích tài liệu giáo dục. Hãy phân tích TÀI LIỆU THAM KHẢO sau và trích xuất thông tin hữu ích cho việc viết SKKN (Sáng kiến Kinh nghiệm):

📚 **TÀI LIỆU THAM KHẢO:**
${truncatedContent}

---

Hãy phân tích và trả về kết quả theo format sau:

## 📖 1. NỘI DUNG CHÍNH
- Liệt kê các chủ đề, khái niệm, kiến thức quan trọng
- Tóm tắt ý chính của tài liệu

## 🔧 2. PHƯƠNG PHÁP / KỸ THUẬT (nếu có)
- Các phương pháp dạy học được đề cập
- Kỹ thuật, chiến lược giảng dạy

## 📊 3. SỐ LIỆU / DỮ LIỆU QUAN TRỌNG (nếu có)
- Thống kê, bảng biểu
- Kết quả nghiên cứu, khảo sát

## 💡 4. GỢI Ý ÁP DỤNG CHO SKKN
- Cách tận dụng tài liệu này vào đề tài SKKN
- Các điểm có thể tham khảo, trích dẫn
- Ý tưởng phát triển giải pháp

⚠️ Lưu ý: Trả lời ngắn gọn, súc tích, tập trung vào thông tin hữu ích nhất.`
    : `Bạn là chuyên gia về quy trình viết SKKN. Hãy phân tích MẪU YÊU CẦU SKKN sau và trích xuất thông tin quan trọng:

📋 **MẪU YÊU CẦU SKKN:**
${truncatedContent}

---

Hãy phân tích và trả về kết quả theo format sau:

## 📝 1. CẤU TRÚC YÊU CẦU
- Các phần bắt buộc phải có
- Thứ tự các mục
- Quy định về format

## ⭐ 2. TIÊU CHÍ ĐÁNH GIÁ (nếu có)
- Các tiêu chí chấm điểm
- Thang điểm
- Trọng số các phần

## 📏 3. YÊU CẦU ĐẶC BIỆT
- Độ dài tối thiểu/tối đa
- Font chữ, cỡ chữ, căn lề
- Quy định về trích dẫn, tài liệu tham khảo

## ⚠️ 4. LƯU Ý QUAN TRỌNG
- Các điểm cần tuân thủ nghiêm ngặt
- Lỗi thường gặp cần tránh
- Điểm khác biệt so với mẫu chuẩn (nếu có)

⚠️ Lưu ý: Trả lời ngắn gọn, súc tích, tập trung vào thông tin cần thiết nhất.`;

  try {
    const text = await generateContentWithResilience({
      apiKey,
      contents: prompt,
      selectedModel,
      provider,
      label: 'AnalyzeDocument',
      thinkingLevel: ThinkingLevel.LOW,
      maxOutputTokens: 16384,
    });
    return text || 'Không thể phân tích tài liệu. Vui lòng thử lại.';
  } catch (error: any) {
    console.error('Lỗi phân tích tài liệu:', error);
    throw new Error(getFriendlyErrorMessage(error).message);
  }
};

interface SKKNSection {
  id: string;
  level: number;
  title: string;
  suggestedContent?: string;
}

export const extractSKKNStructure = async (
  apiKey: string,
  templateContent: string,
  selectedModel?: string,
  provider: AiProvider = 'gemini'
): Promise<SKKNSection[]> => {
  const truncatedContent = templateContent.substring(0, 25000);

  const prompt = `Bạn là chuyên gia phân tích cấu trúc tài liệu SKKN (Sáng kiến Kinh nghiệm).

NHIỆM VỤ: Phân tích MẪU YÊU CẦU SKKN sau và TRÍCH XUẤT CHÍNH XÁC cấu trúc các mục/phần.

═══════════════════════════════════════════════════════════════
MẪU SKKN CẦN PHÂN TÍCH:
═══════════════════════════════════════════════════════════════
${truncatedContent}
═══════════════════════════════════════════════════════════════

TRẢ VỀ JSON ARRAY với format CHÍNH XÁC sau (KHÔNG có text khác, CHỈ JSON):

[
  {"id": "1", "level": 1, "title": "PHẦN I: ĐẶT VẤN ĐỀ"},
  {"id": "1.1", "level": 2, "title": "1. Lý do chọn đề tài"},
  {"id": "1.2", "level": 2, "title": "2. Mục đích nghiên cứu"},
  {"id": "2", "level": 1, "title": "PHẦN II: NỘI DUNG"},
  {"id": "2.1", "level": 2, "title": "1. Cơ sở lý luận"},
  {"id": "2.1.1", "level": 3, "title": "1.1. Khái niệm"},
  ...
]

QUY TẮC QUAN TRỌNG:
1. level 1: Phần lớn nhất (PHẦN I, PHẦN II, CHƯƠNG 1, MỤC A...)
2. level 2: Mục con (1., 2., I.1., 1.1...)  
3. level 3: Mục nhỏ hơn (a., b., 1.1.1., 1.1.2...)
4. Giữ NGUYÊN tiêu đề gốc trong mẫu (không dịch, không sửa)
5. Trích xuất TẤT CẢ các mục có trong mẫu
6. CHỈ TRẢ VỀ JSON ARRAY, KHÔNG giải thích, KHÔNG markdown code block

BẮT ĐẦU JSON NGAY:`;

  try {
    const responseText = (await generateContentWithResilience({
      apiKey,
      contents: prompt,
      selectedModel,
      provider,
      label: 'ExtractStructure',
      thinkingLevel: ThinkingLevel.LOW,
      maxOutputTokens: 16384,
    })) || '[]';

    let jsonText = responseText.trim();
    if (jsonText.startsWith('```json')) {
      jsonText = jsonText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (jsonText.startsWith('```')) {
      jsonText = jsonText.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }

    const jsonMatch = jsonText.match(/\[[\s\S]*\]/);
    if (jsonMatch) jsonText = jsonMatch[0];

    const sections: SKKNSection[] = JSON.parse(jsonText);
    return sections.filter(s => s.id && s.title && typeof s.level === 'number');
  } catch (error: any) {
    console.error('Lỗi trích xuất cấu trúc SKKN:', error);
    return [];
  }
};

export const analyzeTitleSKKN = async (
  apiKey: string,
  title: string,
  subject?: string,
  level?: string,
  selectedModel?: string,
  provider: AiProvider = 'gemini'
): Promise<TitleAnalysisResult> => {
  const prompt = `Bạn là chuyên gia phân tích tên đề tài Sáng kiến kinh nghiệm (SKKN) với 20 năm kinh nghiệm.

## THÔNG TIN ĐỀ TÀI CẦN PHÂN TÍCH:
- Tên đề tài: "${title}"
${subject ? `- Môn học/Lĩnh vực: ${subject}` : ''}
${level ? `- Cấp học: ${level}` : ''}

## QUY TRÌNH KIỂM TRA 3 LỚP:

### LỚP 1: DATABASE NỘI BỘ (Đề tài phổ biến)
So sánh với database đề tài tích hợp:

🔴 TRÙNG LẶP CAO (80-90%):
- "Ứng dụng AI trong dạy học môn [X]"
- "Sử dụng ChatGPT hỗ trợ [công việc Y]"
- "Ứng dụng Canva thiết kế bài giảng"
- "Sử dụng Kahoot/Quizizz tăng tính tương tác"
- "Dạy học trực tuyến qua Google Meet/Zoom"
- "Ứng dụng Google Classroom quản lý lớp học"

🟡 TRÙNG LẶP TRUNG BÌNH (60-70%):
- "Dạy học theo dự án (PBL) môn [X]"
- "Phương pháp dạy học tích cực môn [X]"
- "Dạy học theo nhóm hiệu quả"
- "Phát triển năng lực tự học của học sinh"

🟢 TRÙNG LẶP THẤP (20-40%):
- "Kết hợp AI và PBL trong dạy STEM lớp 8"
- Các đề tài kết hợp nhiều phương pháp
- Đề tài có đối tượng đặc biệt (HS khuyết tật, vùng cao)

### LỚP 2: TÌM KIẾM ONLINE (Mô phỏng)
Ước tính số lượng đề tài tương tự trên:
- Cổng SKKN Bộ GD&ĐT
- Sở GD&ĐT các tỉnh
- Tạp chí Giáo dục
- Google Scholar

### LỚP 3: WEBSITE CHUYÊN NGÀNH
- violet.vn, tailieu.vn, 123doc.net
- thuvienvatly.com, giaoducthoidai.vn

## CHẤM ĐIỂM (TỔNG 100 ĐIỂM):

1. **Độ cụ thể (max 25đ)**:
   - 25: Có đầy đủ: môn học, cấp học, công cụ, phạm vi cụ thể
   - 20: Có 3/4 yếu tố
   - 15: Có 2/4 yếu tố
   - 10: Chỉ có 1 yếu tố cụ thể
   - 5: Quá chung chung

2. **Tính mới (max 30đ)**:
   - 30: Chưa ai làm, hoàn toàn mới
   - 25: Kết hợp 2-3 yếu tố mới
   - 20: Có 1 điểm mới rõ ràng
   - 15: Cải tiến từ đề tài cũ
   - 10: Đã có nhiều người làm
   - 5: Trùng lặp hoàn toàn

3. **Tính khả thi (max 25đ)**:
   - 25: Rất dễ thực hiện, nguồn lực sẵn có
   - 20: Khả thi, cần chuẩn bị ít
   - 15: Khả thi nhưng cần thời gian/chi phí
   - 10: Khó khăn, cần nhiều nguồn lực
   - 5: Không khả thi

4. **Độ rõ ràng (max 20đ)**:
   - 20: Tên ngắn gọn, dễ hiểu, có từ khóa rõ
   - 15: Rõ ràng nhưng hơi dài
   - 10: Có thể hiểu nhưng chưa tối ưu
   - 5: Khó hiểu, rườm rà

## PHÁT HIỆN VẤN ĐỀ:
- Từ ngữ chung chung: "ứng dụng công nghệ", "nâng cao chất lượng", "một số biện pháp"
- Từ quá tham vọng: "toàn diện", "cách mạng hóa", "đột phá"
- Công cụ lỗi thời: "băng hình", "đĩa CD", "máy chiếu overhead"
- Công cụ quá phổ biến: "ChatGPT", "Kahoot", "Google Classroom"

## ĐỀ XUẤT 5 TÊN THAY THẾ (Công thức):
1. Cụ thể hóa: Thêm [Cấp học] + [Bối cảnh đặc biệt]
2. Kết hợp: [Công nghệ A] + [Phương pháp B] + [Môn học C]
3. Đối tượng đặc biệt: [Phương pháp] + [HS đặc thù] + [Mục tiêu]
4. Bài học cụ thể: [Phương pháp] + [Bài/Chương cụ thể] + [Công cụ]
5. Tạo công cụ mới: Thiết kế [Công cụ tự tạo] + [Mục đích]

TRẢ VỀ JSON (KHÔNG có markdown code block, CHỈ JSON thuần):
{
  "structure": {
    "action": "Từ khóa hành động (hoặc rỗng)",
    "tool": "Công cụ/Phương tiện (hoặc rỗng)",
    "subject": "Môn học/Lĩnh vực",
    "scope": "Phạm vi (lớp, cấp học)",
    "purpose": "Mục đích"
  },
  "duplicateLevel": "Cao|Trung bình|Thấp",
  "duplicateDetails": "Giải thích chi tiết về mức độ trùng lặp",
  "scores": {
    "specificity": <điểm>,
    "novelty": <điểm>,
    "feasibility": <điểm>,
    "clarity": <điểm>,
    "total": <tổng điểm>
  },
  "scoreDetails": [
    { "category": "Độ cụ thể", "score": <điểm>, "maxScore": 25, "reason": "lý do" },
    { "category": "Tính mới", "score": <điểm>, "maxScore": 30, "reason": "lý do" },
    { "category": "Tính khả thi", "score": <điểm>, "maxScore": 25, "reason": "lý do" },
    { "category": "Độ rõ ràng", "score": <điểm>, "maxScore": 20, "reason": "lý do" }
  ],
  "problems": ["Vấn đề 1", "Vấn đề 2"],
  "suggestions": [
    { "title": "Tên đề tài thay thế 1", "strength": "Điểm mạnh", "predictedScore": <điểm dự kiến> },
    { "title": "Tên đề tài thay thế 2", "strength": "Điểm mạnh", "predictedScore": <điểm dự kiến> },
    { "title": "Tên đề tài thay thế 3", "strength": "Điểm mạnh", "predictedScore": <điểm dự kiến> },
    { "title": "Tên đề tài thay thế 4", "strength": "Điểm mạnh", "predictedScore": <điểm dự kiến> },
    { "title": "Tên đề tài thay thế 5", "strength": "Điểm mạnh", "predictedScore": <điểm dự kiến> }
  ],
  "relatedTopics": ["Đề tài mới nổi 1", "Đề tài mới nổi 2", "Đề tài mới nổi 3"],
  "overallVerdict": "Kết luận tổng quan và lời khuyên"
}

BẮT ĐẦU JSON NGAY:`;

  try {
    const responseText = (await generateContentWithResilience({
      apiKey,
      contents: prompt,
      selectedModel,
      provider,
      label: 'AnalyzeTitle',
      thinkingLevel: ThinkingLevel.LOW,
      maxOutputTokens: 16384,
    })) || '{}';

    let jsonText = responseText.trim();
    if (jsonText.startsWith('```json')) {
      jsonText = jsonText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (jsonText.startsWith('```')) {
      jsonText = jsonText.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }

    const jsonMatch = jsonText.match(/\{[\s\S]*\}/);
    if (jsonMatch) jsonText = jsonMatch[0];

    const result: TitleAnalysisResult = JSON.parse(jsonText);
    return result;
  } catch (error: any) {
    console.error('Lỗi phân tích đề tài:', error);
    throw new Error(getFriendlyErrorMessage(error).message);
  }
};
