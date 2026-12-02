import { AiProvider, GEMINI_FALLBACK_MODELS, AGENT_PLATFORM_FALLBACK_MODELS } from '../constants';
import {
    GOOGLE_AI_API_KEY_PATTERN,
    isValidGoogleAiApiKey,
    maskGoogleAiApiKey,
    normalizeGoogleAiApiKey,
} from './googleAiApiKeyValidation';

export {
    GOOGLE_AI_API_KEY_PATTERN,
    isValidGoogleAiApiKey,
    maskGoogleAiApiKey,
    normalizeGoogleAiApiKey,
};

/**
 * API Key Manager (v5.0 — 24/11/2026)
 * - Quản lý tối đa 30 API key với cơ chế xoay vòng tự động + cooldown riêng theo từng cặp (key, model).
 * - Tách biệt tuyệt đối giữa Gemini API (`gemini_api_keys` / `gemini_api_key`) và Agent Platform API (`agent_platform_api_key`).
 * - Key dự phòng từ .env (`VITE_GEMINI_API_KEYS`) chỉ giữ trong RAM (source: 'env', isHidden: true), tuyệt đối không ghi vào localStorage.
 */

export type ApiKeyStatus = 'active' | 'error' | 'cooldown';
export type ApiKeySource = 'user' | 'env';

export interface ApiKeyInfo {
    key: string;
    name: string;
    status: ApiKeyStatus;
    source?: ApiKeySource;
    isHidden?: boolean;
    lastError?: string;
    lastErrorModel?: string;
    errorCount: number;
    cooldownUntil?: number; // Timestamp khi hết cooldown chung
    modelCooldowns?: Record<string, number>; // Cooldown riêng theo từng model: { [modelId]: timestamp }
    addedAt: number;
}

export interface ApiKeyRotationResult {
    success: boolean;
    hasMoreKeys: boolean;
    newKey?: string;
    message: string;
}

export interface BulkAddResult {
    added: number;
    duplicates: number;
    invalid: number;
    limitReached: number;
    total: number;
    addedKeys: string[];
}

export type KeyRotationCallback = (info: { fromKey: string; toKey: string; reason: string }) => void;
export type AllKeysFailedCallback = () => void;

interface ProviderKeyList {
    keys: ApiKeyInfo[];
    currentIndex: number;
}

const STORAGE_KEYS: Record<AiProvider, { list: string; single: string }> = {
    'gemini': { list: 'gemini_api_keys', single: 'gemini_api_key' },
    'agent-platform': { list: 'agent_platform_api_keys', single: 'agent_platform_api_key' },
};

const MAX_KEYS = 30;
const RPM_COOLDOWN_MS = 65 * 1000;          // 65 giây cho giới hạn tốc độ theo phút (RPM)
const RPD_COOLDOWN_MS = 15 * 60 * 1000;     // 15 phút cho lỗi hết quota ngày (RPD) trên 1 model
const DEFAULT_COOLDOWN_MS = 3 * 60 * 1000;  // 3 phút mặc định khi không rõ loại 429

const getFallbackModelsForProvider = (provider: AiProvider): readonly string[] =>
    provider === 'agent-platform' ? AGENT_PLATFORM_FALLBACK_MODELS : GEMINI_FALLBACK_MODELS;

const hasLocalStorage = (): boolean => {
    try {
        return typeof localStorage !== 'undefined' && localStorage !== null;
    } catch {
        return false;
    }
};

// Đọc danh sách API key ngầm từ biến môi trường (.env.local) — CHỈ giữ trong RAM
const getEnvKeys = (provider: AiProvider): string[] => {
    const raw = provider === 'agent-platform'
        ? (import.meta.env.VITE_AGENT_PLATFORM_API_KEYS || '')
        : (import.meta.env.VITE_GEMINI_API_KEYS || '');
    if (!raw) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    raw.split(/[\r\n,;\s]+/)
        .map((k: string) => normalizeGoogleAiApiKey(k))
        .filter((k: string) => isValidGoogleAiApiKey(k))
        .forEach((k: string) => {
            if (!seen.has(k)) {
                seen.add(k);
                result.push(k);
            }
        });
    return result;
};

class ApiKeyManager {
    private lists: Partial<Record<AiProvider, ProviderKeyList>> = {};
    private onKeyRotation?: KeyRotationCallback;
    private onAllKeysFailed?: AllKeysFailedCallback;

    getProvider(): AiProvider {
        if (!hasLocalStorage()) return 'gemini';
        const stored = localStorage.getItem('google_ai_provider');
        // Di trú giá trị cũ 'vertex' về 'gemini' theo api.md §III
        if (stored === 'vertex') {
            localStorage.setItem('google_ai_provider', 'gemini');
            localStorage.removeItem('google_ai_provider_selection_source');
            return 'gemini';
        }
        if (stored === 'agent-platform' || stored === 'gemini') {
            return stored;
        }
        return 'gemini';
    }

    setProvider(provider: AiProvider): void {
        if (!hasLocalStorage()) return;
        localStorage.setItem('google_ai_provider', provider);
        localStorage.setItem('google_ai_provider_selection_source', 'manual');
    }

    setOnKeyRotation(callback: KeyRotationCallback) {
        this.onKeyRotation = callback;
    }

    setOnAllKeysFailed(callback: AllKeysFailedCallback) {
        this.onAllKeysFailed = callback;
    }

    private getList(provider?: AiProvider): ProviderKeyList {
        const activeProvider = provider || this.getProvider();
        if (!this.lists[activeProvider]) {
            this.lists[activeProvider] = this.loadFromStorage(activeProvider);
        }
        return this.lists[activeProvider]!;
    }

    private loadFromStorage(provider: AiProvider): ProviderKeyList {
        const { list: listKey, single: singleKey } = STORAGE_KEYS[provider];
        const result: ProviderKeyList = { keys: [], currentIndex: 0 };
        const envKeys = getEnvKeys(provider);
        const envKeySet = new Set(envKeys);

        try {
            if (hasLocalStorage()) {
                const stored = localStorage.getItem(listKey);
                if (stored) {
                    const data = JSON.parse(stored);
                    const rawKeys = Array.isArray(data.keys)
                        ? data.keys.filter((k: any) => k && typeof k.key === 'string')
                        : [];

                    result.keys = rawKeys
                        .map((k: any): ApiKeyInfo => {
                            const normalized = normalizeGoogleAiApiKey(k.key);
                            const isEnv = k.source === 'env' || envKeySet.has(normalized);
                            return {
                                key: normalized,
                                name: k.name || 'Key của tôi',
                                status: k.status === 'error' || k.status === 'cooldown' ? k.status : 'active',
                                source: isEnv ? 'env' : 'user',
                                isHidden: isEnv,
                                lastError: k.lastError,
                                lastErrorModel: k.lastErrorModel,
                                errorCount: Number.isFinite(k.errorCount) ? k.errorCount : 0,
                                cooldownUntil: k.cooldownUntil,
                                modelCooldowns: k.modelCooldowns && typeof k.modelCooldowns === 'object' ? { ...k.modelCooldowns } : {},
                                addedAt: Number.isFinite(k.addedAt) ? k.addedAt : Date.now(),
                            };
                        })
                        .filter((k: ApiKeyInfo) => isValidGoogleAiApiKey(k.key) && k.source !== 'env');

                    result.currentIndex = Number.isInteger(data.currentIndex) ? data.currentIndex : 0;
                }

                // Tương thích ngược: nạp key ở ô đơn (gemini_api_key / agent_platform_api_key)
                const preferredRaw = localStorage.getItem(singleKey) || '';
                const preferred = normalizeGoogleAiApiKey(preferredRaw);
                if (preferred && isValidGoogleAiApiKey(preferred) && !envKeySet.has(preferred)) {
                    let idx = result.keys.findIndex(k => k.key === preferred);
                    if (idx === -1 && result.keys.length < MAX_KEYS) {
                        result.keys.unshift(this.newKeyInfo(preferred, 'Key của tôi', 'user'));
                        idx = 0;
                    }
                    if (idx !== -1 && result.keys.length === 1) {
                        result.currentIndex = idx;
                    }
                }
            }
        } catch (e) {
            console.error(`Lỗi load API keys cho ${provider}:`, e);
        }

        // Nạp ngầm env keys vào RAM sau key người dùng (KHÔNG ghi xuống localStorage)
        let envIdx = 0;
        for (const envKey of envKeys) {
            if (result.keys.length >= MAX_KEYS) break;
            if (!result.keys.some(k => k.key === envKey)) {
                envIdx++;
                result.keys.push(this.newKeyInfo(envKey, `Key dự phòng #${envIdx}`, 'env'));
            }
        }

        if (result.currentIndex < 0 || result.currentIndex >= result.keys.length) {
            result.currentIndex = 0;
        }
        return result;
    }

    private newKeyInfo(key: string, name: string, source: ApiKeySource): ApiKeyInfo {
        return {
            key,
            name,
            status: 'active',
            source,
            isHidden: source === 'env',
            errorCount: 0,
            modelCooldowns: {},
            addedAt: Date.now(),
        };
    }

    private saveToStorage(provider?: AiProvider): void {
        if (!hasLocalStorage()) return;
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        const { list: listKey, single: singleKey } = STORAGE_KEYS[activeProvider];

        try {
            const userKeys = list.keys.filter(k => k.source !== 'env');
            const current = list.keys[list.currentIndex];
            const userCurrentIndex = current && current.source !== 'env'
                ? Math.max(0, userKeys.findIndex(k => k.key === current.key))
                : 0;

            localStorage.setItem(listKey, JSON.stringify({
                keys: userKeys,
                currentIndex: userCurrentIndex,
            }));

            const activeUserKey = (current && current.source !== 'env' ? current.key : '')
                || userKeys.find(k => k.status === 'active')?.key
                || userKeys[0]?.key
                || '';

            if (activeUserKey) {
                localStorage.setItem(singleKey, activeUserKey);
            } else {
                localStorage.removeItem(singleKey);
            }
        } catch (e) {
            console.error(`Lỗi lưu API keys cho ${activeProvider}:`, e);
        }
    }

    private checkAndResetCooldowns(provider?: AiProvider): void {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        const fallbackModels = getFallbackModelsForProvider(activeProvider);
        const now = Date.now();
        let hasChanges = false;

        list.keys.forEach(keyInfo => {
            if (keyInfo.modelCooldowns) {
                for (const [model, until] of Object.entries(keyInfo.modelCooldowns)) {
                    if (until <= now) {
                        delete keyInfo.modelCooldowns[model];
                        hasChanges = true;
                    }
                }
            }

            if (keyInfo.status === 'cooldown') {
                const generalExpired = !keyInfo.cooldownUntil || keyInfo.cooldownUntil <= now;
                const activeModelCooldowns = Object.values(keyInfo.modelCooldowns || {}).filter(t => t > now);
                if (generalExpired && activeModelCooldowns.length === 0) {
                    keyInfo.status = 'active';
                    keyInfo.errorCount = 0;
                    keyInfo.cooldownUntil = undefined;
                    keyInfo.lastError = undefined;
                    keyInfo.lastErrorModel = undefined;
                    hasChanges = true;
                } else if (generalExpired && activeModelCooldowns.length > 0 && activeModelCooldowns.length < fallbackModels.length) {
                    keyInfo.status = 'active';
                    keyInfo.cooldownUntil = undefined;
                    hasChanges = true;
                }
            }
        });

        if (hasChanges) {
            this.saveToStorage(activeProvider);
        }
    }

    addKey(key: string, name?: string, provider?: AiProvider): { success: boolean; message: string } {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        const trimmedKey = normalizeGoogleAiApiKey(key);

        if (!isValidGoogleAiApiKey(trimmedKey)) {
            return { success: false, message: 'Key không đúng định dạng (cần bắt đầu bằng AIza... hoặc AQ...)' };
        }

        const existing = list.keys.find(k => k.key === trimmedKey);
        if (existing) {
            if (existing.status !== 'active' || (existing.modelCooldowns && Object.keys(existing.modelCooldowns).length > 0)) {
                existing.status = 'active';
                existing.errorCount = 0;
                existing.cooldownUntil = undefined;
                existing.modelCooldowns = {};
                existing.lastError = undefined;
                existing.lastErrorModel = undefined;
                this.saveToStorage(activeProvider);
            }
            return { success: false, message: 'Key này đã tồn tại trong danh sách' };
        }

        if (list.keys.length >= MAX_KEYS) {
            return { success: false, message: `Đã đạt giới hạn tối đa ${MAX_KEYS} key` };
        }

        const userCount = list.keys.filter(k => k.source !== 'env').length;
        const newKey = this.newKeyInfo(trimmedKey, name?.trim() || `Key ${userCount + 1}`, 'user');

        // Đặt key người dùng TRƯỚC key env ẩn để luôn ưu tiên key người dùng
        const firstEnvIdx = list.keys.findIndex(k => k.source === 'env');
        if (firstEnvIdx === -1) {
            list.keys.push(newKey);
        } else {
            list.keys.splice(firstEnvIdx, 0, newKey);
            if (list.currentIndex >= firstEnvIdx) {
                list.currentIndex++;
            }
        }

        this.saveToStorage(activeProvider);
        return { success: true, message: 'Đã thêm key thành công' };
    }

    /** Thêm hàng loạt nhiều API key cùng lúc (xuống dòng, dấu phẩy, chấm phẩy, khoảng trắng) */
    addKeysBulk(rawText: string, namePrefix = 'Key', provider?: AiProvider): BulkAddResult {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        const tokens = (rawText || '')
            .split(/[\r\n,;\t ]+/)
            .map(token => normalizeGoogleAiApiKey(token))
            .filter(token => token.length > 0);

        let added = 0;
        let duplicates = 0;
        let invalid = 0;
        let limitReached = 0;
        const addedKeys: string[] = [];

        for (const token of tokens) {
            if (!isValidGoogleAiApiKey(token)) {
                invalid++;
                continue;
            }
            if (list.keys.some(k => k.key === token)) {
                duplicates++;
                continue;
            }
            if (list.keys.length >= MAX_KEYS) {
                limitReached++;
                continue;
            }
            const userCount = list.keys.filter(k => k.source !== 'env').length;
            const res = this.addKey(token, `${namePrefix} ${userCount + 1}`, activeProvider);
            if (res.success) {
                added++;
                addedKeys.push(token);
            }
        }

        return {
            added,
            duplicates,
            invalid,
            limitReached,
            total: list.keys.length,
            addedKeys,
        };
    }

    /** Thêm (nếu chưa có) và đặt làm key đang ưu tiên */
    useKey(key: string, provider?: AiProvider): { success: boolean; message: string } {
        const activeProvider = provider || this.getProvider();
        const trimmedKey = normalizeGoogleAiApiKey(key);
        const list = this.getList(activeProvider);
        if (!list.keys.some(k => k.key === trimmedKey)) {
            const added = this.addKey(trimmedKey, 'Key của tôi', activeProvider);
            if (!added.success) return added;
        }
        return this.setActiveKey(trimmedKey, activeProvider);
    }

    removeKey(key: string, provider?: AiProvider): { success: boolean; message: string } {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        const index = list.keys.findIndex(k => k.key === key);
        if (index === -1) {
            return { success: false, message: 'Không tìm thấy key' };
        }
        if (list.keys[index].source === 'env') {
            return { success: false, message: 'Không thể xóa key dự phòng hệ thống' };
        }

        list.keys.splice(index, 1);
        if (index < list.currentIndex) {
            list.currentIndex--;
        }
        if (list.currentIndex >= list.keys.length) {
            list.currentIndex = 0;
        }
        this.saveToStorage(activeProvider);
        return { success: true, message: 'Đã xóa key' };
    }

    clearAllUserKeys(provider?: AiProvider): void {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        list.keys = list.keys.filter(k => k.source === 'env');
        list.currentIndex = 0;
        this.saveToStorage(activeProvider);
    }

    isKeyModelAvailable(key: string, model?: string, provider?: AiProvider): boolean {
        const activeProvider = provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        const keyInfo = this.getList(activeProvider).keys.find(k => k.key === key);
        if (!keyInfo) return true;
        if (keyInfo.status === 'error') return false;
        const now = Date.now();
        if (keyInfo.cooldownUntil && keyInfo.cooldownUntil > now) return false;
        if (model && keyInfo.modelCooldowns?.[model] && keyInfo.modelCooldowns[model] > now) {
            return false;
        }
        return true;
    }

    /** Trả về toàn bộ các key khả dụng cho 1 model cụ thể theo thứ tự xoay vòng */
    getAvailableKeysForModel(model: string, preferredKey?: string, provider?: AiProvider): string[] {
        const activeProvider = provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        const list = this.getList(activeProvider);
        if (list.keys.length === 0) return preferredKey ? [preferredKey] : [];

        const result: string[] = [];
        const addIfAvailable = (k: string) => {
            if (!k || result.includes(k)) return;
            if (this.isKeyModelAvailable(k, model, activeProvider)) {
                result.push(k);
            }
        };

        if (preferredKey) addIfAvailable(preferredKey);
        for (let i = 0; i < list.keys.length; i++) {
            const idx = (list.currentIndex + i) % list.keys.length;
            addIfAvailable(list.keys[idx].key);
        }
        return result;
    }

    getActiveKey(provider?: AiProvider, model?: string): string | null {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        this.checkAndResetCooldowns(activeProvider);
        if (list.keys.length === 0) return null;

        for (let i = 0; i < list.keys.length; i++) {
            const idx = (list.currentIndex + i) % list.keys.length;
            if (this.isKeyModelAvailable(list.keys[idx].key, model, activeProvider)) {
                list.currentIndex = idx;
                return list.keys[idx].key;
            }
        }

        // Nếu mọi key đều cooldown trên model được hỏi nhưng có key chưa bị error (vẫn chạy được model Free Tier khác)
        for (let i = 0; i < list.keys.length; i++) {
            const idx = (list.currentIndex + i) % list.keys.length;
            if (list.keys[idx].status !== 'error') {
                list.currentIndex = idx;
                return list.keys[idx].key;
            }
        }
        return null;
    }

    /**
     * Đánh dấu cặp (key, model) chạm hạn mức 429/RPM với cooldown riêng cho model đó —
     * KHÔNG đánh dấu key invalid và KHÔNG khóa key trên các model Free Tier còn lại!
     */
    markKeyModelQuotaError(
        key: string,
        model: string,
        errorType: 'QUOTA_EXCEEDED' | 'RATE_LIMIT',
        options?: { isPerMinute?: boolean; retryDelaySec?: number; provider?: AiProvider }
    ): ApiKeyRotationResult {
        const activeProvider = options?.provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        const list = this.getList(activeProvider);
        const keyInfo = list.keys.find(k => k.key === key);
        if (!keyInfo) {
            return { success: false, hasMoreKeys: false, message: 'Không tìm thấy key trong kho' };
        }

        let cooldownMs = DEFAULT_COOLDOWN_MS;
        if (options?.retryDelaySec && options.retryDelaySec > 0) {
            cooldownMs = Math.min(Math.max((options.retryDelaySec + 3) * 1000, 15_000), RPD_COOLDOWN_MS);
        } else if (errorType === 'RATE_LIMIT' || options?.isPerMinute) {
            cooldownMs = RPM_COOLDOWN_MS;
        } else {
            cooldownMs = RPD_COOLDOWN_MS;
        }

        const until = Date.now() + cooldownMs;
        if (!keyInfo.modelCooldowns) keyInfo.modelCooldowns = {};
        keyInfo.modelCooldowns[model] = until;
        keyInfo.lastError = errorType;
        keyInfo.lastErrorModel = model;
        keyInfo.errorCount++;

        const fallbackModels = getFallbackModelsForProvider(activeProvider);
        const now = Date.now();
        const blockedModels = fallbackModels.filter(m => (keyInfo.modelCooldowns?.[m] || 0) > now);
        if (blockedModels.length >= fallbackModels.length) {
            keyInfo.status = 'cooldown';
            keyInfo.cooldownUntil = Math.min(...blockedModels.map(m => keyInfo.modelCooldowns![m]));
        }

        this.saveToStorage(activeProvider);
        return this.rotateToNextKey(errorType, activeProvider, model);
    }

    markKeyError(key: string, errorType: string, provider?: AiProvider, model?: string): ApiKeyRotationResult {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        const keyInfo = list.keys.find(k => k.key === key);
        if (!keyInfo) {
            return { success: false, hasMoreKeys: false, message: 'Không tìm thấy key' };
        }

        keyInfo.lastError = errorType;
        if (model) keyInfo.lastErrorModel = model;

        // Các lỗi dịch vụ/model/mạng: KHÔNG phạt key
        if (
            errorType === 'MODEL_OVERLOADED' ||
            errorType === 'TRANSIENT_SERVER_ERROR' ||
            errorType === 'SERVER_ERROR' ||
            errorType === 'NOT_FOUND' ||
            errorType === 'NETWORK_ERROR'
        ) {
            return {
                success: false,
                hasMoreKeys: this.hasAvailableKeys(activeProvider, model),
                message: 'Model đang quá tải tạm thời; API key vẫn sẵn sàng.',
            };
        }

        if (errorType === 'QUOTA_EXCEEDED' || errorType === 'RATE_LIMIT') {
            if (model) {
                return this.markKeyModelQuotaError(key, model, errorType, { provider: activeProvider });
            }
            keyInfo.errorCount++;
            keyInfo.status = 'cooldown';
            keyInfo.cooldownUntil = Date.now() + (errorType === 'RATE_LIMIT' ? RPM_COOLDOWN_MS : DEFAULT_COOLDOWN_MS);
            this.saveToStorage(activeProvider);
            return this.rotateToNextKey(errorType, activeProvider);
        }

        keyInfo.errorCount++;
        if (errorType === 'INVALID_API_KEY') {
            keyInfo.status = 'error';
        } else if (errorType === 'PERMISSION_DENIED') {
            keyInfo.status = 'cooldown';
            keyInfo.cooldownUntil = Date.now() + RPD_COOLDOWN_MS;
        }

        this.saveToStorage(activeProvider);
        return this.rotateToNextKey(errorType, activeProvider, model);
    }

    rotateToNextKey(reason: string = 'manual', provider?: AiProvider, model?: string): ApiKeyRotationResult {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        this.checkAndResetCooldowns(activeProvider);
        if (list.keys.length === 0) {
            return { success: false, hasMoreKeys: false, message: 'Chưa có API key nào' };
        }

        const fromKey = list.keys[list.currentIndex]?.key;
        for (let i = 1; i <= list.keys.length; i++) {
            const nextIndex = (list.currentIndex + i) % list.keys.length;
            const nextKey = list.keys[nextIndex];

            if (this.isKeyModelAvailable(nextKey.key, model, activeProvider)) {
                if (nextKey.key === fromKey && reason !== 'manual' && reason !== 'manual_retry') {
                    continue;
                }
                list.currentIndex = nextIndex;
                this.saveToStorage(activeProvider);

                if (this.onKeyRotation && fromKey && fromKey !== nextKey.key) {
                    this.onKeyRotation({
                        fromKey: this.maskKey(fromKey),
                        toKey: this.maskKey(nextKey.key),
                        reason,
                    });
                }

                return {
                    success: true,
                    hasMoreKeys: true,
                    newKey: nextKey.key,
                    message: `Đã chuyển sang ${nextKey.name} (${this.maskKey(nextKey.key)})`,
                };
            }
        }

        if (this.onAllKeysFailed) {
            this.onAllKeysFailed();
        }

        return {
            success: false,
            hasMoreKeys: false,
            message: model
                ? `Tất cả API key đều đã tạm nghỉ trên model ${model}`
                : 'Tất cả API key đều không khả dụng',
        };
    }

    getSoonestCooldownMs(model?: string, provider?: AiProvider): number | null {
        const activeProvider = provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        const now = Date.now();
        let soonest = Infinity;

        for (const k of this.getList(activeProvider).keys) {
            if (k.status === 'error') continue;
            if (this.isKeyModelAvailable(k.key, model, activeProvider)) return 0;

            const generalUntil = k.cooldownUntil && k.cooldownUntil > now ? k.cooldownUntil : 0;
            const modelUntil = model && k.modelCooldowns?.[model] && k.modelCooldowns[model] > now
                ? k.modelCooldowns[model]
                : 0;
            const effectiveUntil = Math.max(generalUntil, modelUntil);
            if (effectiveUntil > now && effectiveUntil < soonest) {
                soonest = effectiveUntil;
            }
        }

        return soonest === Infinity ? null : Math.max(0, soonest - now);
    }

    getActiveModelCooldowns(key: string, provider?: AiProvider): Record<string, number> {
        const activeProvider = provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        const keyInfo = this.getList(activeProvider).keys.find(k => k.key === key);
        if (!keyInfo?.modelCooldowns) return {};
        const now = Date.now();
        const active: Record<string, number> = {};
        for (const [m, until] of Object.entries(keyInfo.modelCooldowns)) {
            if (until > now) active[m] = until - now;
        }
        return active;
    }

    getAllKeys(provider?: AiProvider): ApiKeyInfo[] {
        const activeProvider = provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        return this.getList(activeProvider).keys.map(k => ({
            ...k,
            modelCooldowns: k.modelCooldowns ? { ...k.modelCooldowns } : {},
        }));
    }

    getKeyStats(provider?: AiProvider): {
        total: number;
        active: number;
        error: number;
        cooldown: number;
        userTotal: number;
        envTotal: number;
        partialCooldown: number;
    } {
        const activeProvider = provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        const keys = this.getList(activeProvider).keys;
        const now = Date.now();
        const partialCooldown = keys.filter(k =>
            k.status === 'active' && Object.values(k.modelCooldowns || {}).some(t => t > now)
        ).length;

        return {
            total: keys.length,
            active: keys.filter(k => k.status === 'active').length,
            error: keys.filter(k => k.status === 'error').length,
            cooldown: keys.filter(k => k.status === 'cooldown').length,
            userTotal: keys.filter(k => k.source !== 'env').length,
            envTotal: keys.filter(k => k.source === 'env').length,
            partialCooldown,
        };
    }

    resetKey(key: string, provider?: AiProvider): { success: boolean; message: string } {
        const activeProvider = provider || this.getProvider();
        const keyInfo = this.getList(activeProvider).keys.find(k => k.key === key);
        if (!keyInfo) return { success: false, message: 'Không tìm thấy key' };

        keyInfo.status = 'active';
        keyInfo.errorCount = 0;
        keyInfo.cooldownUntil = undefined;
        keyInfo.modelCooldowns = {};
        keyInfo.lastError = undefined;
        keyInfo.lastErrorModel = undefined;

        this.saveToStorage(activeProvider);
        return { success: true, message: 'Đã kích hoạt lại key' };
    }

    updateKeyName(key: string, newName: string, provider?: AiProvider): { success: boolean; message: string } {
        const activeProvider = provider || this.getProvider();
        const keyInfo = this.getList(activeProvider).keys.find(k => k.key === key);
        if (!keyInfo) return { success: false, message: 'Không tìm thấy key' };

        keyInfo.name = newName.trim() || keyInfo.name;
        this.saveToStorage(activeProvider);
        return { success: true, message: 'Đã cập nhật tên key' };
    }

    maskKey(key: string): string {
        return maskGoogleAiApiKey(key);
    }

    hasAvailableKeys(provider?: AiProvider, model?: string): boolean {
        const activeProvider = provider || this.getProvider();
        this.checkAndResetCooldowns(activeProvider);
        return this.getList(activeProvider).keys.some(k => this.isKeyModelAvailable(k.key, model, activeProvider));
    }

    getCurrentIndex(provider?: AiProvider): number {
        return this.getList(provider).currentIndex;
    }

    getMaxKeys(): number {
        return MAX_KEYS;
    }

    setActiveKey(keyOrIndex: string | number, provider?: AiProvider): { success: boolean; message: string } {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        const index = typeof keyOrIndex === 'number'
            ? keyOrIndex
            : list.keys.findIndex(k => k.key === normalizeGoogleAiApiKey(keyOrIndex));

        if (index < 0 || index >= list.keys.length) {
            return { success: false, message: 'Key không tồn tại' };
        }

        const keyInfo = list.keys[index];
        keyInfo.status = 'active';
        keyInfo.errorCount = 0;
        keyInfo.cooldownUntil = undefined;
        keyInfo.modelCooldowns = {};
        keyInfo.lastError = undefined;
        keyInfo.lastErrorModel = undefined;

        list.currentIndex = index;
        this.saveToStorage(activeProvider);
        return { success: true, message: `Đã chuyển sang ${keyInfo.name}` };
    }

    resetAllKeys(provider?: AiProvider): { success: boolean; message: string } {
        const activeProvider = provider || this.getProvider();
        let resetCount = 0;
        this.getList(activeProvider).keys.forEach(keyInfo => {
            const hadModelCd = keyInfo.modelCooldowns && Object.keys(keyInfo.modelCooldowns).length > 0;
            if (keyInfo.status !== 'active' || hadModelCd) {
                keyInfo.status = 'active';
                keyInfo.errorCount = 0;
                keyInfo.cooldownUntil = undefined;
                keyInfo.modelCooldowns = {};
                keyInfo.lastError = undefined;
                keyInfo.lastErrorModel = undefined;
                resetCount++;
            }
        });

        this.saveToStorage(activeProvider);
        return { success: true, message: `Đã làm mới ${resetCount} key` };
    }

    getNextAvailableKey(provider?: AiProvider, model?: string): string | null {
        const activeProvider = provider || this.getProvider();
        const list = this.getList(activeProvider);
        this.checkAndResetCooldowns(activeProvider);
        for (let i = 1; i <= list.keys.length; i++) {
            const nextKey = list.keys[(list.currentIndex + i) % list.keys.length];
            if (this.isKeyModelAvailable(nextKey.key, model, activeProvider)) {
                return nextKey.key;
            }
        }
        return null;
    }

    getEnvKeyCount(provider?: AiProvider): number {
        return this.getList(provider).keys.filter(k => k.source === 'env').length;
    }

    /** Agent Platform key lưu riêng ở agent_platform_api_key theo api.md §III */
    getAgentPlatformKey(): string {
        if (!hasLocalStorage()) return '';
        return normalizeGoogleAiApiKey(localStorage.getItem('agent_platform_api_key') || '');
    }

    saveAgentPlatformKey(key: string): void {
        if (!hasLocalStorage()) return;
        const clean = normalizeGoogleAiApiKey(key);
        if (clean) {
            localStorage.setItem('agent_platform_api_key', clean);
        } else {
            localStorage.removeItem('agent_platform_api_key');
        }
    }
}

export const apiKeyManager = new ApiKeyManager();
