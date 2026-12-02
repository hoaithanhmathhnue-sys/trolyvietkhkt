import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Button } from './Button';
import {
    Key, X, Zap, Cpu, Sparkles, ExternalLink, Bot, Globe, ShieldCheck,
    Server, Loader2, CheckCircle2, Plus, Trash2, RefreshCw, AlertCircle,
    Clock, FlaskConical, Check
} from 'lucide-react';
import {
    AiProvider,
    DEFAULT_GEMINI_MODEL,
    DEFAULT_AGENT_PLATFORM_MODEL,
    GEMINI_MODELS,
    GEMINI_FALLBACK_MODELS,
    AGENT_PLATFORM_MODELS,
    GEMINI_MODEL_STORAGE_KEY,
    LEGACY_GEMINI_MODEL_STORAGE_KEYS,
    MODEL_INFO,
} from '../constants';
import {
    apiKeyManager,
    isValidGoogleAiApiKey,
    normalizeGoogleAiApiKey,
    type ApiKeyInfo,
} from '../services/apiKeyManager';
import {
    validateApiKey,
    checkServerProxyAvailable,
    getServerProxyStatus,
    type ServerProxyStatus,
} from '../services/geminiService';

interface ApiKeyModalProps {
    isOpen: boolean;
    /** key = null nghĩa là dùng kho key dự phòng (server proxy / env) */
    onSave: (key: string | null, selectedModel: string, provider: AiProvider) => void;
    onClose: () => void;
    isDismissible?: boolean;
    currentProvider?: AiProvider;
}

const ModelIcon: React.FC<{ modelId: string }> = ({ modelId }) => {
    if (modelId.startsWith('gemini-4')) return <Sparkles className="w-5 h-5" />;
    if (modelId.includes('flash-lite')) return <Zap className="w-5 h-5" />;
    if (modelId.includes('-pro')) return <Sparkles className="w-5 h-5" />;
    return <Cpu className="w-5 h-5" />;
};

const formatDurationShort = (ms: number): string => {
    const totalSec = Math.max(1, Math.ceil(ms / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return min > 0 ? `${min}p ${sec}s` : `${sec}s`;
};

export const ApiKeyModal: React.FC<ApiKeyModalProps> = ({
    isOpen,
    onSave,
    onClose,
    isDismissible = true,
    currentProvider,
}) => {
    const [provider, setProvider] = useState<AiProvider>(currentProvider || apiKeyManager.getProvider());
    const [selectedModel, setSelectedModel] = useState<string>(DEFAULT_GEMINI_MODEL);

    // Tab Gemini: Kho nhiều API key xoay vòng (tối đa 30 key)
    const [bulkKeyInput, setBulkKeyInput] = useState('');
    const [poolKeys, setPoolKeys] = useState<ApiKeyInfo[]>([]);
    const [currentPoolIndex, setCurrentPoolIndex] = useState<number>(0);
    const [bulkFeedback, setBulkFeedback] = useState<{ ok: boolean; text: string } | null>(null);
    const [testingKey, setTestingKey] = useState<string | null>(null);
    const [isTestingAll, setIsTestingAll] = useState(false);
    const [keyTestResults, setKeyTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});

    // Tab Agent Platform: 1 key riêng tách biệt
    const [agentApiKey, setAgentApiKey] = useState('');
    const [showAgentKey, setShowAgentKey] = useState(false);
    const [isTestingAgent, setIsTestingAgent] = useState(false);
    const [agentTestResult, setAgentTestResult] = useState<{ ok: boolean; title: string; message: string } | null>(null);

    // Server Proxy ngầm (/api/gemini)
    const [serverProxy, setServerProxy] = useState<ServerProxyStatus>(() => getServerProxyStatus());
    const [error, setError] = useState('');

    const refreshPoolState = useCallback(() => {
        setPoolKeys(apiKeyManager.getAllKeys('gemini'));
        setCurrentPoolIndex(apiKeyManager.getCurrentIndex('gemini'));
    }, []);

    useEffect(() => {
        if (!isOpen) return;

        LEGACY_GEMINI_MODEL_STORAGE_KEYS.forEach(k => localStorage.removeItem(k));
        const activeProvider = currentProvider || apiKeyManager.getProvider();
        setProvider(activeProvider);
        setAgentApiKey(apiKeyManager.getAgentPlatformKey());

        const savedModel = localStorage.getItem(GEMINI_MODEL_STORAGE_KEY);
        const validModels: readonly string[] = activeProvider === 'agent-platform' ? AGENT_PLATFORM_MODELS : GEMINI_MODELS;
        const defaultModel = activeProvider === 'agent-platform' ? DEFAULT_AGENT_PLATFORM_MODEL : DEFAULT_GEMINI_MODEL;

        setSelectedModel(savedModel && validModels.includes(savedModel) ? savedModel : defaultModel);
        setBulkKeyInput('');
        setBulkFeedback(null);
        setAgentTestResult(null);
        setError('');
        refreshPoolState();

        checkServerProxyAvailable().then(status => setServerProxy(status));
    }, [isOpen, currentProvider, refreshPoolState]);

    // Cập nhật bộ đếm ngược cooldown mỗi 2 giây khi modal đang mở
    useEffect(() => {
        if (!isOpen || provider !== 'gemini') return;
        const timer = setInterval(refreshPoolState, 2000);
        return () => clearInterval(timer);
    }, [isOpen, provider, refreshPoolState]);

    const handleProviderChange = (newProvider: AiProvider) => {
        setProvider(newProvider);
        setError('');
        setBulkFeedback(null);
        setAgentTestResult(null);

        if (newProvider === 'agent-platform') {
            setAgentApiKey(apiKeyManager.getAgentPlatformKey());
        } else {
            refreshPoolState();
        }

        const validModels: readonly string[] = newProvider === 'agent-platform' ? AGENT_PLATFORM_MODELS : GEMINI_MODELS;
        const defaultModel = newProvider === 'agent-platform' ? DEFAULT_AGENT_PLATFORM_MODEL : DEFAULT_GEMINI_MODEL;
        if (!validModels.includes(selectedModel)) {
            setSelectedModel(defaultModel);
        }
    };

    const handleAddBulkKeys = () => {
        if (!bulkKeyInput.trim()) {
            setBulkFeedback({ ok: false, text: 'Hãy dán ít nhất 1 API key (AIzaSy... hoặc AQ...) vào ô phía trên.' });
            return;
        }
        const res = apiKeyManager.addKeysBulk(bulkKeyInput, 'Key', 'gemini');
        refreshPoolState();
        setError('');

        if (res.added > 0) {
            setBulkKeyInput('');
            const extras: string[] = [];
            if (res.duplicates > 0) extras.push(`bỏ qua ${res.duplicates} key trùng`);
            if (res.invalid > 0) extras.push(`${res.invalid} dòng sai định dạng`);
            if (res.limitReached > 0) extras.push(`${res.limitReached} key vượt giới hạn ${apiKeyManager.getMaxKeys()}`);
            setBulkFeedback({
                ok: true,
                text: `✅ Đã thêm ${res.added} API key vào kho xoay vòng${extras.length ? ` (${extras.join(', ')})` : ''}. Tổng hiện có: ${res.total} key.`,
            });
            if (res.addedKeys[0] && !apiKeyManager.hasAvailableKeys('gemini')) {
                apiKeyManager.setActiveKey(res.addedKeys[0], 'gemini');
                refreshPoolState();
            }
        } else {
            const reasons: string[] = [];
            if (res.duplicates > 0) reasons.push(`${res.duplicates} key đã tồn tại`);
            if (res.invalid > 0) reasons.push(`${res.invalid} key sai định dạng (cần bắt đầu bằng AIza... hoặc AQ...)`);
            if (res.limitReached > 0) reasons.push(`đã đạt giới hạn tối đa ${apiKeyManager.getMaxKeys()} key`);
            setBulkFeedback({
                ok: false,
                text: `⚠️ Không thêm được key mới: ${reasons.join(', ') || 'chưa nhận diện được key hợp lệ'}.`,
            });
        }
    };

    const handleTestSinglePoolKey = async (keyInfo: ApiKeyInfo) => {
        setTestingKey(keyInfo.key);
        try {
            const result = await validateApiKey(keyInfo.key, 'gemini', selectedModel);
            if (result.ok) {
                apiKeyManager.resetKey(keyInfo.key, 'gemini');
                setKeyTestResults(prev => ({
                    ...prev,
                    [keyInfo.key]: { ok: true, message: `Hoạt động tốt (${result.workingModel || selectedModel})` },
                }));
            } else {
                if (result.errorType === 'INVALID_API_KEY') {
                    apiKeyManager.markKeyError(keyInfo.key, 'INVALID_API_KEY', 'gemini', selectedModel);
                } else if (result.errorType === 'QUOTA_EXCEEDED' || result.errorType === 'RATE_LIMIT') {
                    apiKeyManager.markKeyModelQuotaError(keyInfo.key, selectedModel, result.errorType, { provider: 'gemini' });
                }
                setKeyTestResults(prev => ({
                    ...prev,
                    [keyInfo.key]: { ok: false, message: result.title },
                }));
            }
            refreshPoolState();
        } finally {
            setTestingKey(null);
        }
    };

    const handleTestAllKeys = async () => {
        const all = apiKeyManager.getAllKeys('gemini');
        if (all.length === 0) {
            setBulkFeedback({ ok: false, text: 'Chưa có API key nào trong kho để kiểm tra.' });
            return;
        }
        setIsTestingAll(true);
        setBulkFeedback(null);
        let okCount = 0;
        try {
            for (const item of all) {
                setTestingKey(item.key);
                const result = await validateApiKey(item.key, 'gemini', selectedModel);
                if (result.ok) {
                    okCount++;
                    apiKeyManager.resetKey(item.key, 'gemini');
                    setKeyTestResults(prev => ({
                        ...prev,
                        [item.key]: { ok: true, message: `OK (${result.workingModel || selectedModel})` },
                    }));
                } else {
                    if (result.errorType === 'INVALID_API_KEY') {
                        apiKeyManager.markKeyError(item.key, 'INVALID_API_KEY', 'gemini', selectedModel);
                    } else if (result.errorType === 'QUOTA_EXCEEDED' || result.errorType === 'RATE_LIMIT') {
                        apiKeyManager.markKeyModelQuotaError(item.key, selectedModel, result.errorType, { provider: 'gemini' });
                    }
                    setKeyTestResults(prev => ({
                        ...prev,
                        [item.key]: { ok: false, message: result.title },
                    }));
                }
                refreshPoolState();
            }
            setBulkFeedback({
                ok: okCount > 0,
                text: okCount > 0
                    ? `🧪 Kiểm tra xong: ${okCount}/${all.length} API key đang hoạt động tốt với ${selectedModel}.`
                    : `⚠️ Không có key nào vượt qua kiểm tra với ${selectedModel} (có thể đang hết quota hoặc sai key).`,
            });
        } finally {
            setTestingKey(null);
            setIsTestingAll(false);
        }
    };

    const handleTestAgentKey = async () => {
        const clean = normalizeGoogleAiApiKey(agentApiKey);
        setAgentTestResult(null);
        if (!clean || !isValidGoogleAiApiKey(clean)) {
            setError('Vui lòng nhập Agent Platform API Key hợp lệ (AIza... hoặc AQ...) trước khi kiểm tra.');
            return;
        }
        setError('');
        setIsTestingAgent(true);
        try {
            const res = await validateApiKey(clean, 'agent-platform', selectedModel);
            setAgentTestResult({ ok: res.ok, title: res.title, message: res.message });
        } finally {
            setIsTestingAgent(false);
        }
    };

    const handleSave = () => {
        if (provider === 'agent-platform') {
            const clean = normalizeGoogleAiApiKey(agentApiKey);
            if (!clean) {
                setError('Vui lòng nhập Agent Platform API Key.');
                return;
            }
            if (!isValidGoogleAiApiKey(clean)) {
                setError('API Key không hợp lệ. Key phải bắt đầu bằng "AIza..." hoặc "AQ...".');
                return;
            }
            const validModel = (AGENT_PLATFORM_MODELS as readonly string[]).includes(selectedModel)
                ? selectedModel
                : DEFAULT_AGENT_PLATFORM_MODEL;
            apiKeyManager.saveAgentPlatformKey(clean);
            apiKeyManager.setProvider('agent-platform');
            localStorage.setItem(GEMINI_MODEL_STORAGE_KEY, validModel);
            setError('');
            onSave(clean, validModel, 'agent-platform');
            return;
        }

        // Tab Gemini: nếu user vừa dán key vào textarea mà chưa bấm "+ Thêm vào kho", tự thêm luôn
        if (bulkKeyInput.trim()) {
            const bulkRes = apiKeyManager.addKeysBulk(bulkKeyInput, 'Key', 'gemini');
            refreshPoolState();
            if (bulkRes.added === 0 && bulkRes.duplicates === 0 && apiKeyManager.getAllKeys('gemini').length === 0) {
                setError('API Key vừa dán không đúng định dạng. Key hợp lệ bắt đầu bằng "AIzaSy..." hoặc "AQ...".');
                return;
            }
            setBulkKeyInput('');
        }

        const validModel = (GEMINI_MODELS as readonly string[]).includes(selectedModel)
            ? selectedModel
            : DEFAULT_GEMINI_MODEL;
        const activeKey = apiKeyManager.getActiveKey('gemini', validModel) || apiKeyManager.getAllKeys('gemini')[0]?.key || '';

        if (!activeKey && !serverProxy.available) {
            setError('Vui lòng thêm ít nhất 1 Gemini API Key vào kho (nên dùng 2–5 key để tự xoay vòng tránh hết quota).');
            return;
        }

        apiKeyManager.setProvider('gemini');
        localStorage.setItem(GEMINI_MODEL_STORAGE_KEY, validModel);
        setError('');
        onSave(activeKey || null, validModel, 'gemini');
    };

    const stats = useMemo(() => apiKeyManager.getKeyStats('gemini'), [poolKeys]);

    if (!isOpen) return null;

    const currentModels = provider === 'agent-platform' ? AGENT_PLATFORM_MODELS : GEMINI_MODELS;
    const selectedModelInfo = MODEL_INFO[selectedModel];

    return (
        <div className="fixed inset-0 bg-black/55 backdrop-blur-xs z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] overflow-hidden flex flex-col">
                {/* Header */}
                <div className="px-6 py-4 border-b border-gray-100 flex-shrink-0 relative bg-gradient-to-r from-sky-600 to-teal-600 text-white">
                    {isDismissible && (
                        <button
                            onClick={onClose}
                            className="absolute top-4 right-4 text-white/80 hover:text-white transition-colors p-1.5 rounded-lg hover:bg-white/15"
                            aria-label="Đóng"
                        >
                            <X size={20} />
                        </button>
                    )}

                    <div className="flex items-center gap-3 pr-8">
                        <div className="p-2.5 bg-white/20 text-white rounded-xl">
                            <Key className="w-5 h-5" />
                        </div>
                        <div>
                            <h2 className="text-lg font-bold">Cài đặt Model &amp; Kho API Key Xoay Vòng</h2>
                            <p className="text-xs text-sky-100">
                                Mặc định Gemini 4 Hydrogen (Miễn phí) • Hỗ trợ tối đa {apiKeyManager.getMaxKeys()} key chống hết quota 429
                            </p>
                        </div>
                    </div>

                    {/* Tab Chuyển đổi Provider */}
                    <div className="mt-4 grid grid-cols-2 gap-2 bg-black/15 p-1 rounded-xl text-xs sm:text-sm font-medium">
                        <button
                            type="button"
                            onClick={() => handleProviderChange('gemini')}
                            className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg transition-all ${
                                provider === 'gemini'
                                    ? 'bg-white text-sky-700 shadow-sm font-semibold'
                                    : 'text-white/90 hover:bg-white/10'
                            }`}
                        >
                            <Globe className="w-4 h-4" />
                            <span>Gemini API (Free Tier)</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => handleProviderChange('agent-platform')}
                            className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg transition-all ${
                                provider === 'agent-platform'
                                    ? 'bg-white text-emerald-700 shadow-sm font-semibold'
                                    : 'text-white/90 hover:bg-white/10'
                            }`}
                        >
                            <Bot className="w-4 h-4" />
                            <span>Agent Platform API</span>
                        </button>
                    </div>
                </div>

                {/* Body - Scrollable */}
                <div className="flex-1 overflow-y-auto p-6 space-y-5">
                    {/* Mô tả provider */}
                    <div className={`p-3 rounded-xl border text-xs leading-relaxed flex items-start gap-2.5 ${
                        provider === 'agent-platform'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-sky-50 border-sky-200 text-sky-800'
                    }`}>
                        {provider === 'agent-platform' ? (
                            <>
                                <Server className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                                <div>
                                    <strong>Chế độ Agent Platform API:</strong> Kết nối hạ tầng Google Cloud Express Mode tốc độ cao, lưu API Key tách biệt hoàn toàn với Gemini API.
                                </div>
                            </>
                        ) : (
                            <>
                                <Globe className="w-4 h-4 text-sky-600 flex-shrink-0 mt-0.5" />
                                <div>
                                    <strong>Chế độ Gemini API (2 tầng chống hết quota):</strong> Tự xoay vòng tất cả API key khả dụng trên cùng model; nếu hết lượt mới chuyển sang model miễn phí kế tiếp (6 model × N key = 6N nguồn quota độc lập).
                                </div>
                            </>
                        )}
                    </div>

                    {/* 1. Chọn Model */}
                    <div>
                        <label className="block text-sm font-semibold text-gray-800 mb-2.5">
                            1. Chọn Mô Hình (Model) ưu tiên
                        </label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {currentModels.map((modelId) => {
                                const info = MODEL_INFO[modelId];
                                const isSelected = selectedModel === modelId;
                                return (
                                    <button
                                        key={modelId}
                                        type="button"
                                        onClick={() => setSelectedModel(modelId)}
                                        className={`relative flex items-start gap-2.5 p-3 rounded-xl border-2 transition-all text-left ${isSelected
                                            ? provider === 'agent-platform'
                                                ? 'border-emerald-500 bg-emerald-50/70 shadow-sm'
                                                : 'border-sky-500 bg-sky-50/70 shadow-sm'
                                            : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50'
                                            }`}
                                    >
                                        <div className={`p-1.5 rounded-lg shrink-0 mt-0.5 ${
                                            isSelected
                                                ? provider === 'agent-platform' ? 'bg-emerald-600 text-white' : 'bg-sky-600 text-white'
                                                : 'bg-gray-100 text-gray-600'
                                        }`}>
                                            <ModelIcon modelId={modelId} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                <span className={`font-semibold text-sm ${
                                                    isSelected
                                                        ? provider === 'agent-platform' ? 'text-emerald-900' : 'text-sky-900'
                                                        : 'text-gray-900'
                                                }`}>
                                                    {info?.name || modelId}
                                                </span>
                                                {info?.badge && (
                                                    <span className={`px-1.5 py-0.5 text-[10px] font-bold rounded-full ${
                                                        info.isDefault
                                                            ? 'bg-emerald-100 text-emerald-700'
                                                            : info.access === 'paid-only'
                                                                ? 'bg-amber-100 text-amber-800'
                                                                : 'bg-sky-100 text-sky-700'
                                                    }`}>
                                                        {info.badge}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[11px] text-gray-500 mt-0.5 leading-snug">
                                                {info?.description || ''}
                                            </p>
                                        </div>
                                        {isSelected && (
                                            <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                                                provider === 'agent-platform' ? 'bg-emerald-600' : 'bg-sky-600'
                                            }`}>
                                                <Check className="w-3 h-3 text-white" />
                                            </div>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                        {selectedModelInfo?.priceNote && (
                            <div className="mt-2.5 p-2.5 rounded-lg border bg-amber-50 border-amber-200 text-amber-800 text-xs">
                                <strong>Lưu ý:</strong> {selectedModelInfo.priceNote}
                            </div>
                        )}
                    </div>

                    {/* 2. Quản lý API Key */}
                    {provider === 'gemini' ? (
                        <div className="border-t border-gray-100 pt-4 space-y-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <label className="text-sm font-semibold text-gray-800">
                                    🔑 2. Kho Gemini API Key Xoay Vòng (tối đa {apiKeyManager.getMaxKeys()} key)
                                </label>
                                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-semibold">
                                        {stats.active} sẵn sàng
                                    </span>
                                    {stats.cooldown > 0 && (
                                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-semibold">
                                            {stats.cooldown} tạm nghỉ
                                        </span>
                                    )}
                                    {stats.error > 0 && (
                                        <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-semibold">
                                            {stats.error} lỗi
                                        </span>
                                    )}
                                </div>
                            </div>

                            {serverProxy.available && (
                                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-2.5 text-xs text-emerald-800">
                                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                                    <div>
                                        <strong>Kho key dự phòng bảo mật trên máy chủ đang bật ({serverProxy.keyCount} key ẩn).</strong>{' '}
                                        Bạn có thể dùng ngay hoặc dán thêm key cá nhân bên dưới để ưu tiên dùng trước.
                                    </div>
                                </div>
                            )}

                            {stats.envTotal > 0 && (
                                <div className="p-3 bg-sky-50 border border-sky-200 rounded-xl flex items-start gap-2.5 text-xs text-sky-800">
                                    <ShieldCheck className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
                                    <span>
                                        Đã nạp ngầm <strong>{stats.envTotal} API key dự phòng</strong> từ cấu hình môi trường (tự động ẩn giá trị key để bảo mật).
                                    </span>
                                </div>
                            )}

                            {/* Ô dán hàng loạt nhiều key */}
                            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 space-y-2.5">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-gray-700">
                                        Dán 1 hoặc nhiều API Key (mỗi dòng 1 key, hoặc cách nhau dấu phẩy):
                                    </span>
                                    <span className="text-[11px] text-gray-500">AIzaSy... &amp; AQ...</span>
                                </div>
                                <textarea
                                    rows={3}
                                    value={bulkKeyInput}
                                    onChange={(e) => {
                                        setBulkKeyInput(e.target.value);
                                        setBulkFeedback(null);
                                        setError('');
                                    }}
                                    placeholder={'Dán nhiều API key từ nhiều Gmail để không lo hết quota:\nAIzaSy...key1\nAIzaSy...key2\nAIzaSy...key3'}
                                    className="w-full px-3 py-2 rounded-lg border border-gray-300 bg-white focus:ring-2 focus:ring-sky-500 focus:border-transparent outline-none text-xs font-mono resize-y"
                                />

                                <div className="flex flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={handleAddBulkKeys}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 text-white hover:bg-sky-700 transition-colors"
                                    >
                                        <Plus size={14} />
                                        Thêm vào kho xoay vòng
                                    </button>

                                    {poolKeys.length > 0 && (
                                        <>
                                            <button
                                                type="button"
                                                onClick={handleTestAllKeys}
                                                disabled={isTestingAll || testingKey !== null}
                                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-sky-300 text-sky-700 bg-white hover:bg-sky-50 disabled:opacity-50 transition-colors"
                                            >
                                                {isTestingAll ? <Loader2 size={14} className="animate-spin" /> : <FlaskConical size={14} />}
                                                {isTestingAll ? 'Đang kiểm tra...' : 'Kiểm tra tất cả'}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    apiKeyManager.resetAllKeys('gemini');
                                                    setKeyTestResults({});
                                                    refreshPoolState();
                                                    setBulkFeedback({ ok: true, text: '🔄 Đã reset trạng thái tất cả key về Sẵn sàng.' });
                                                }}
                                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-emerald-300 text-emerald-700 bg-white hover:bg-emerald-50 transition-colors"
                                            >
                                                <RefreshCw size={13} />
                                                Reset tất cả
                                            </button>
                                        </>
                                    )}
                                </div>

                                {bulkFeedback && (
                                    <div className={`p-2.5 rounded-lg text-xs font-medium border ${
                                        bulkFeedback.ok
                                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                            : 'bg-amber-50 border-amber-200 text-amber-800'
                                    }`}>
                                        {bulkFeedback.text}
                                    </div>
                                )}
                            </div>

                            {/* Danh sách key trong kho */}
                            {poolKeys.length > 0 && (
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-semibold text-gray-700">
                                            Danh sách key trong kho ({poolKeys.length} key — bấm &quot;Dùng&quot; để đặt ưu tiên #1):
                                        </span>
                                        {stats.userTotal > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (window.confirm('Xóa toàn bộ các API key bạn đã nhập?')) {
                                                        apiKeyManager.clearAllUserKeys('gemini');
                                                        setKeyTestResults({});
                                                        refreshPoolState();
                                                    }
                                                }}
                                                className="text-[11px] text-red-500 hover:text-red-700 hover:underline"
                                            >
                                                Xóa tất cả key của tôi
                                            </button>
                                        )}
                                    </div>

                                    <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                                        {poolKeys.map((keyInfo, idx) => {
                                            const isCurrent = idx === currentPoolIndex;
                                            const isEnv = keyInfo.source === 'env';
                                            const masked = apiKeyManager.maskKey(keyInfo.key);
                                            const activeModelCds = apiKeyManager.getActiveModelCooldowns(keyInfo.key, 'gemini');
                                            const cdModelCount = Object.keys(activeModelCds).length;
                                            const soonestCdMs = keyInfo.cooldownUntil
                                                ? Math.max(0, keyInfo.cooldownUntil - Date.now())
                                                : cdModelCount > 0
                                                    ? Math.min(...Object.values(activeModelCds))
                                                    : 0;
                                            const testRes = keyTestResults[keyInfo.key];
                                            const isTestingThis = testingKey === keyInfo.key;

                                            return (
                                                <div
                                                    key={keyInfo.key}
                                                    className={`p-2.5 rounded-xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                                                        isCurrent && keyInfo.status === 'active'
                                                            ? 'border-sky-400 bg-sky-50/70'
                                                            : keyInfo.status === 'error'
                                                                ? 'border-red-200 bg-red-50/50'
                                                                : keyInfo.status === 'cooldown'
                                                                    ? 'border-amber-200 bg-amber-50/50'
                                                                    : 'border-gray-200 bg-white'
                                                    }`}
                                                >
                                                    <div className="min-w-0 flex-1">
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            <span className="font-semibold text-xs text-gray-800">{keyInfo.name}</span>
                                                            <span className="font-mono text-[11px] text-gray-600 bg-gray-100 px-1.5 py-0.5 rounded">
                                                                {masked}
                                                            </span>
                                                            {isEnv && (
                                                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700">
                                                                    Hệ thống (ẩn)
                                                                </span>
                                                            )}
                                                            {isCurrent && keyInfo.status === 'active' && (
                                                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-sky-600 text-white">
                                                                    Đang ưu tiên
                                                                </span>
                                                            )}
                                                        </div>

                                                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                                                            {keyInfo.status === 'error' ? (
                                                                <span className="inline-flex items-center gap-1 text-red-600 font-medium">
                                                                    <AlertCircle size={12} /> Key lỗi / không hợp lệ
                                                                </span>
                                                            ) : keyInfo.status === 'cooldown' ? (
                                                                <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                                                                    <Clock size={12} /> Tạm nghỉ hết quota ({soonestCdMs > 0 ? `còn ${formatDurationShort(soonestCdMs)}` : 'sắp mở lại'})
                                                                </span>
                                                            ) : cdModelCount > 0 ? (
                                                                <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                                                                    <Clock size={12} /> Hết lượt {cdModelCount}/{GEMINI_FALLBACK_MODELS.length} model (còn {GEMINI_FALLBACK_MODELS.length - cdModelCount} model dùng được)
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                                                    <CheckCircle2 size={12} /> Sẵn sàng
                                                                </span>
                                                            )}

                                                            {testRes && (
                                                                <span className={`font-medium ${testRes.ok ? 'text-emerald-700' : 'text-red-600'}`}>
                                                                    • {testRes.message}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>

                                                    <div className="flex items-center gap-1.5 shrink-0">
                                                        {!isCurrent && keyInfo.status !== 'error' && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    apiKeyManager.setActiveKey(keyInfo.key, 'gemini');
                                                                    refreshPoolState();
                                                                }}
                                                                className="px-2 py-1 text-[11px] font-semibold rounded-lg border border-sky-300 text-sky-700 bg-white hover:bg-sky-50"
                                                            >
                                                                Dùng
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            disabled={isTestingThis || isTestingAll}
                                                            onClick={() => handleTestSinglePoolKey(keyInfo)}
                                                            className="px-2 py-1 text-[11px] font-semibold rounded-lg border border-gray-300 text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50"
                                                        >
                                                            {isTestingThis ? '...' : 'Test'}
                                                        </button>
                                                        {(keyInfo.status !== 'active' || cdModelCount > 0) && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    apiKeyManager.resetKey(keyInfo.key, 'gemini');
                                                                    refreshPoolState();
                                                                }}
                                                                title="Kích hoạt lại key"
                                                                className="p-1.5 rounded-lg border border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50"
                                                            >
                                                                <RefreshCw size={13} />
                                                            </button>
                                                        )}
                                                        {!isEnv && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    apiKeyManager.removeKey(keyInfo.key, 'gemini');
                                                                    refreshPoolState();
                                                                }}
                                                                title="Xóa key"
                                                                className="p-1.5 rounded-lg border border-red-200 text-red-600 bg-white hover:bg-red-50"
                                                            >
                                                                <Trash2 size={13} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* Mẹo tránh hết quota */}
                            <div className="p-3.5 bg-amber-50/80 border border-amber-200 rounded-xl text-xs text-amber-800 space-y-1.5">
                                <p className="font-semibold text-amber-900 flex items-center gap-1.5">
                                    <Sparkles className="w-4 h-4 text-amber-600" />
                                    Mẹo tránh hết quota giữa chừng khi viết đề tài KHKT dài:
                                </p>
                                <ol className="space-y-1 list-decimal list-inside">
                                    <li>Tạo miễn phí <strong>2–5 API Key</strong> từ các tài khoản Gmail khác nhau tại Google AI Studio.</li>
                                    <li>Dán toàn bộ các key vào ô trên (mỗi dòng 1 key) rồi bấm <strong>&quot;Thêm vào kho xoay vòng&quot;</strong>.</li>
                                    <li>5 key × 6 model miễn phí = <strong>30 nguồn quota độc lập</strong>, tự động xoay liên tục không gián đoạn.</li>
                                </ol>
                                <a
                                    href="https://aistudio.google.com/api-keys"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="mt-1.5 inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition-colors font-medium"
                                >
                                    <ExternalLink size={13} />
                                    Lấy API Key miễn phí tại Google AI Studio
                                </a>
                            </div>
                        </div>
                    ) : (
                        /* TAB AGENT PLATFORM API (riêng biệt theo api.md §III) */
                        <div className="border-t border-gray-100 pt-4 space-y-3.5">
                            <label className="block text-sm font-semibold text-emerald-800">
                                🔑 2. Agent Platform API Key
                            </label>
                            <div className="flex gap-2">
                                <div className="relative flex-1">
                                    <input
                                        type={showAgentKey ? 'text' : 'password'}
                                        value={agentApiKey}
                                        onChange={(e) => {
                                            setAgentApiKey(e.target.value);
                                            setAgentTestResult(null);
                                            setError('');
                                        }}
                                        placeholder="Nhập Agent Platform API Key (AQ... hoặc AIza...)"
                                        className="w-full px-3.5 py-2.5 pr-16 rounded-xl border border-gray-300 focus:ring-2 focus:ring-emerald-500 focus:border-transparent outline-none text-sm font-mono"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowAgentKey(!showAgentKey)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-500 hover:text-gray-700"
                                    >
                                        {showAgentKey ? 'Ẩn' : 'Hiện'}
                                    </button>
                                </div>
                                <button
                                    type="button"
                                    onClick={handleTestAgentKey}
                                    disabled={isTestingAgent}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 shrink-0"
                                >
                                    {isTestingAgent ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                                    Kiểm tra
                                </button>
                            </div>

                            {agentTestResult && (
                                <div className={`p-3 rounded-xl text-xs border ${
                                    agentTestResult.ok
                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                        : 'bg-red-50 border-red-200 text-red-700'
                                }`}>
                                    <strong>{agentTestResult.title}:</strong> {agentTestResult.message}
                                </div>
                            )}

                            <div className="p-3.5 bg-emerald-50/70 border border-emerald-200 rounded-xl text-xs text-emerald-800 space-y-1.5">
                                <p className="font-semibold text-emerald-900">📖 Hướng dẫn lấy Agent Platform API Key:</p>
                                <ol className="list-decimal list-inside space-y-1">
                                    <li>Truy cập Google Cloud Console (Express Mode)</li>
                                    <li>Bật Agent Platform API và tạo API Key</li>
                                    <li>Sao chép key và dán vào ô trên</li>
                                </ol>
                                <a
                                    href="https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/start/api-keys"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="mt-1.5 inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors font-medium"
                                >
                                    <ExternalLink size={13} />
                                    Lấy Agent Platform API Key
                                </a>
                            </div>
                        </div>
                    )}

                    {/* Error message */}
                    {error && (
                        <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
                            <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    <p className="text-[11px] text-gray-500">
                        🔒 API Key bạn nhập chỉ lưu cục bộ trên trình duyệt của bạn và chỉ gửi trực tiếp tới Google AI (không gửi cho bên thứ ba).
                    </p>
                </div>

                {/* Footer */}
                <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-3 flex-shrink-0 bg-gray-50">
                    {isDismissible && (
                        <Button variant="secondary" onClick={onClose}>
                            Đóng
                        </Button>
                    )}
                    <Button onClick={handleSave}>
                        Lưu Cấu Hình AI
                    </Button>
                </div>
            </div>
        </div>
    );
};
