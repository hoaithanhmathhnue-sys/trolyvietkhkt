/**
 * Google AI API Key Validation & Masking Helpers (api.md v5.0)
 * Hỗ trợ cả key cũ (AIza...) và key mới (AQ...)
 */

export const GOOGLE_AI_API_KEY_PATTERN = /^(?:AIza|AQ)\S{10,}$/;

export const normalizeGoogleAiApiKey = (key: string): string => {
  return (key || '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/^(?:(?:vite_)?(?:gemini_|agent_platform_)?api[_-]?key|key)\s*[=:]\s*/i, '')
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\s+/g, '');
};

export const isValidGoogleAiApiKey = (key: string): boolean => {
  return GOOGLE_AI_API_KEY_PATTERN.test(normalizeGoogleAiApiKey(key));
};

export const maskGoogleAiApiKey = (key: string): string => {
  const clean = normalizeGoogleAiApiKey(key);
  if (!clean || clean.length < 10) return '***';
  const prefix = clean.startsWith('AIzaSy') ? 'AIzaSy' : clean.slice(0, 4);
  return `${prefix}...${clean.slice(-4)}`;
};
