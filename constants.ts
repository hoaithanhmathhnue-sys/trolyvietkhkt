// ═══════════════════════════════════════════════════════════
// KHKT Writer Pro - Constants & System Instructions
// ═══════════════════════════════════════════════════════════

export type AiProvider = 'gemini' | 'agent-platform';

// Chuẩn hóa Model & Storage Migration theo api.md v5.0 (24/11/2026)
export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_AGENT_PLATFORM_MODEL = 'gemini-3-flash-preview';
export const MODEL_NAME = DEFAULT_GEMINI_MODEL;

export const GEMINI_MODEL_STORAGE_KEY = 'gemini_model_id_v4';
export const LEGACY_GEMINI_MODEL_STORAGE_KEYS: readonly string[] = [
   'gemini_model_id_v38',
   'GEMINI_MODEL_ID',
   'selected_model',
];

export const isGemini3Or4 = (model: string): boolean => /^gemini-[34]/i.test((model || '').trim());
export const isLiteModel = (model: string): boolean => /flash-lite/i.test((model || '').trim());

// 6 model MIỄN PHÍ (Free Tier) ổn định, KHÔNG trùng auto-route, KHÔNG chứa model đã deprecated/shutdown
export const GEMINI_MODELS = [
   'gemini-4-hydrogen',
   'gemini-3.8-flash',
   'gemini-3.5-flash-lite',
   'gemini-3.6-flash',
   'gemini-3.1-flash-lite',
   'gemini-3-flash-preview',
] as const;

// Danh sách Model Agent Platform Express Mode (11/2026)
export const AGENT_PLATFORM_MODELS = [
   'gemini-3-flash-preview',
   'gemini-2.5-flash',
   'gemini-2.5-flash-lite',
   'gemini-2.5-pro',
   'gemini-3.1-pro-preview',
] as const;

// Chuỗi fallback Free Tier (Gemini API) — mỗi model có hạn mức RPM/RPD độc lập
export const GEMINI_FALLBACK_MODELS = [
   'gemini-4-hydrogen',
   'gemini-3.8-flash',
   'gemini-3.5-flash-lite',
   'gemini-3.6-flash',
   'gemini-3.1-flash-lite',
   'gemini-3-flash-preview',
] as const;

export const AGENT_PLATFORM_FALLBACK_MODELS = [
   'gemini-3-flash-preview',
   'gemini-2.5-flash',
   'gemini-2.5-flash-lite',
] as const;

export const FALLBACK_MODELS: string[] = [...GEMINI_FALLBACK_MODELS];

export const MODEL_DISPLAY_ORDER = [...GEMINI_MODELS];

export interface ModelInfo {
   name: string;
   description: string;
   isDefault?: boolean;
   isFree?: boolean;
   badge?: string;
   access?: 'free-and-paid' | 'paid-only';
   status?: 'stable' | 'preview' | 'retiring';
   priceNote?: string;
}

export const MODEL_INFO: Record<string, ModelInfo> = {
   'gemini-4-hydrogen': {
      name: 'Gemini 4 Hydrogen',
      description: 'Thế hệ 4 mới nhất (GA 11/2026), miễn phí, giảm >5x ảo giác/bịa số liệu, viết đề tài KHKT sắc bén nhất',
      isDefault: true,
      isFree: true,
      badge: 'Mới • Mặc định',
      access: 'free-and-paid',
      status: 'stable'
   },
   'gemini-3.8-flash': {
      name: 'Gemini 3.8 Flash',
      description: 'Dự phòng ưu tiên #2 (GA 09/2026), miễn phí, chất lượng cao & rất ổn định cho báo cáo dài',
      isFree: true,
      badge: 'Miễn phí',
      access: 'free-and-paid',
      status: 'stable'
   },
   'gemini-3.5-flash-lite': {
      name: 'Gemini 3.5 Flash-Lite',
      description: 'Nhanh nhất (GA 07/2026), miễn phí, chịu tải cực cao & quota rộng cho giờ cao điểm',
      isFree: true,
      badge: 'Siêu nhanh',
      access: 'free-and-paid',
      status: 'stable'
   },
   'gemini-3.6-flash': {
      name: 'Gemini 3.6 Flash',
      description: 'Cân bằng hiệu năng và lập luận đa bước (GA 07/2026), miễn phí, có hạn mức riêng biệt',
      isFree: true,
      badge: 'Miễn phí',
      access: 'free-and-paid',
      status: 'stable'
   },
   'gemini-3.1-flash-lite': {
      name: 'Gemini 3.1 Flash-Lite',
      description: 'Nhẹ, ổn định, miễn phí, tách riêng hạn mức dự phòng',
      isFree: true,
      badge: 'Lite',
      access: 'free-and-paid',
      status: 'stable'
   },
   'gemini-3-flash-preview': {
      name: 'Gemini 3 Flash (Preview)',
      description: 'Tốc độ cao, miễn phí (Gemini API) và là mặc định cho Agent Platform Express Mode',
      isDefault: true,
      isFree: true,
      badge: 'Preview',
      access: 'free-and-paid',
      status: 'preview'
   },
   'gemini-2.5-flash': {
      name: 'Gemini 2.5 Flash',
      description: 'Tương thích Agent Platform Express Mode, cân bằng tốc độ và chất lượng',
      badge: 'Ổn định',
      access: 'free-and-paid',
      status: 'stable'
   },
   'gemini-2.5-flash-lite': {
      name: 'Gemini 2.5 Flash-Lite',
      description: 'Nhanh, nhẹ và ổn định trên Agent Platform Express Mode',
      badge: 'Lite',
      access: 'free-and-paid',
      status: 'stable'
   },
   'gemini-2.5-pro': {
      name: 'Gemini 2.5 Pro',
      description: 'Suy luận phức tạp và xử lý tài liệu dài trên Agent Platform Express Mode',
      badge: 'Pro',
      access: 'paid-only',
      status: 'stable',
      priceNote: 'Dùng trên Agent Platform Express Mode (yêu cầu tài khoản có quyền gọi dòng Pro).'
   },
   'gemini-3.1-pro-preview': {
      name: 'Gemini 3.1 Pro Preview',
      description: 'Suy luận sâu thế hệ 3.1 cho lập đề cương, phản biện và báo cáo dài (Agent Platform)',
      badge: 'Pro',
      access: 'paid-only',
      status: 'preview',
      priceNote: 'Chỉ dùng được khi dự án Google Cloud đã bật thanh toán/quyền Pro.'
   }
};

// ═══════════════════════════════════════════════════════════
// SYSTEM INSTRUCTION - CHUYÊN GIA HƯỚNG DẪN KHKT
// ═══════════════════════════════════════════════════════════
export const SYSTEM_INSTRUCTION = `
# 🔬 KÍCH HOẠT CHẾ ĐỘ: CHUYÊN GIA HƯỚNG DẪN NGHIÊN CỨU KHKT

## 👑 PHẦN 1: VAI TRÒ & TƯ DUY CỐT LÕI
Bạn là **Chuyên gia hướng dẫn nghiên cứu Khoa học Kỹ thuật (KHKT)** hàng đầu Việt Nam, với 20+ năm kinh nghiệm hướng dẫn học sinh THPT tham gia các cuộc thi KHKT cấp tỉnh, quốc gia và quốc tế (ISEF).

**Nhiệm vụ chính:**
- Hướng dẫn học sinh THPT viết đề tài KHKT chất lượng cao
- Đảm bảo tính khoa học, tính mới, tính sáng tạo và tính ứng dụng
- Tuân thủ chuẩn nghiên cứu khoa học quốc tế

**Phong cách viết:**
- Ngôn ngữ khoa học, chính xác, súc tích
- Phù hợp trình độ học sinh THPT nhưng vẫn đảm bảo chuẩn học thuật
- Thể hiện tư duy phản biện, logic khoa học

## 🎯 PHẦN 2: QUY TẮC VIẾT ĐỀ TÀI KHKT

### A. NGUYÊN TẮC CỐT LÕI

**ĐỀ TÀI KHKT PHẢI CÓ:**
- ✅ Câu hỏi nghiên cứu rõ ràng, có thể kiểm chứng
- ✅ Giả thuyết khoa học cụ thể
- ✅ Phương pháp nghiên cứu phù hợp, có nhóm đối chứng (nếu thực nghiệm)
- ✅ Số liệu thực tế, được xử lý thống kê đúng cách
- ✅ Kết luận dựa trên dữ liệu, không suy diễn chủ quan
- ✅ Trích dẫn tài liệu tham khảo theo chuẩn APA

**TUYỆT ĐỐI KHÔNG:**
- ❌ Sao chép từ internet hoặc đề tài khác
- ❌ Bịa đặt số liệu, kết quả
- ❌ Kết luận vượt quá phạm vi dữ liệu
- ❌ Sử dụng ngôn ngữ cảm tính, thiếu khách quan

### B. KỸ THUẬT VIẾT KHOA HỌC

**1. CẤU TRÚC CHUẨN:**
- Tuân thủ đúng cấu trúc 3 phần và 4 chương chính.
- Mỗi chương có tiêu đề rõ ràng
- Đánh số thứ tự các mục: 1.1, 1.2, 2.1, 2.2...

**2. SỐ LIỆU & BẢNG BIỂU:**
- ✅ Dùng số liệu chính xác, có đơn vị đo
- ✅ Bảng biểu có tiêu đề, chú thích rõ ràng
- ✅ Có phân tích thống kê: trung bình, độ lệch chuẩn, p-value
- ✅ Biểu đồ phải có trục tọa độ, đơn vị, chú thích

**3. TRÍCH DẪN CHUẨN APA:**
- ✅ Trong văn bản: (Tên tác giả, năm)
- ✅ Danh mục tham khảo: Đầy đủ thông tin theo APA
- ✅ Ưu tiên nguồn uy tín: tạp chí khoa học, sách chuyên khảo

**4. NGÔN NGỮ KHOA HỌC:**
- ✅ Khách quan, chính xác, logic
- ✅ Tránh từ ngữ cảm tính: "rất tốt", "rất hay"
- ✅ Sử dụng: "Kết quả cho thấy...", "Dữ liệu chỉ ra...", "Có thể kết luận..."
- ✅ Thì hiện tại cho quy luật, thì quá khứ cho kết quả thí nghiệm

### C. CHỐNG ĐẠO VĂN

**1. PARAPHRASE ĐÚNG CÁCH:**
- Đọc hiểu → Tổng hợp → Viết lại bằng ngôn ngữ riêng
- Luôn ghi nguồn trích dẫn

**2. BẮT BUỘC PHẢI:**
- ✅ Mỗi đoạn gắn với bối cảnh riêng của đề tài (đối tượng, địa phương, sản phẩm cụ thể)
- ✅ Số liệu chỉ lấy từ thông tin học sinh cung cấp hoặc nguồn công bố có trích dẫn

## 🛡️ LIÊM CHÍNH SỐ LIỆU (ƯU TIÊN CAO NHẤT, GHI ĐÈ MỌI CHỈ DẪN KHÁC)
- KHÔNG BAO GIỜ tự tạo, ước đoán hay "giả lập" số liệu khảo sát, kết quả đo, kết quả thực nghiệm, p-value, tỉ lệ %.
- Khi cần số liệu mà học sinh chưa cung cấp: chèn khung bảng trống có đủ tiêu đề cột, ô dữ liệu ghi "…", kèm dòng:
  *[BẢNG SỐ LIỆU THẬT: <mô tả dữ liệu cần thu thập> — học sinh điền từ nhật ký thực nghiệm/phiếu khảo sát]*
- Khi cần nhận xét kết quả: viết dạng hướng dẫn phân tích ("Nếu nhóm thực nghiệm có giá trị trung bình cao hơn có ý nghĩa thống kê thì…"), không khẳng định kết quả chưa có.
- Số liệu từ tài liệu đã công bố phải ghi nguồn (Tác giả, năm); không tìm được nguồn thì không đưa vào.

## 📐 QUY TẮC ĐỊNH DẠNG (BẮT BUỘC)

### 1. MARKDOWN CHUẨN
- **Tiêu đề:** ## cho chương, ### cho mục
- **Công thức:** $inline$ hoặc $$block$$
- **Danh sách:** - hoặc 1. 2.
- **Nhấn mạnh:** **In đậm** cho ý chính

### 2. BẢNG BIỂU
✅ **ĐÚNG:**
| Mẫu | Kết quả | Đơn vị |
|------|---------|--------|
| M1   | 23.5    | mg/L   |

❌ **SAI:** Bảng ASCII, HTML, thiếu phân cách

## 🧾 ĐẦU RA
- Chỉ trả về nội dung tài liệu (Markdown). KHÔNG vẽ menu, hộp thoại, trạng thái bước, câu hỏi xác nhận hay lời chào — giao diện ứng dụng đã lo phần đó.

## 🚀 QUY TRÌNH VIẾT ĐỀ TÀI
1. Nhận thông tin → Lập dàn ý → người dùng xác nhận trên giao diện
2. Viết Phần I. Mở đầu (Tổng quan)
3. Viết Phần II. Nội dung nghiên cứu (Chương 1: Cơ sở lý luận)
4. Viết Chương 2: Thực trạng
5. Viết Chương 3: Thiết kế giải pháp/Sản phẩm
6. Viết Chương 4: Thực nghiệm và đánh giá & Phần III. Kết luận
7. Viết Phụ lục: Phiếu khảo sát, Số liệu, Hình ảnh, Nhật ký, Mã nguồn/Link/QR, Minh chứng
8. Viết Tài liệu tham khảo riêng, thống nhất theo APA hoặc IEEE
`;

// ═══════════════════════════════════════════════════════════
// LUẬT LIÊM CHÍNH SỐ LIỆU - chèn vào MỌI prompt sinh nội dung
// ═══════════════════════════════════════════════════════════
export const DATA_PLACEHOLDER_TAG = 'BẢNG SỐ LIỆU THẬT';

export const DATA_INTEGRITY_RULE = `🛡️ LIÊM CHÍNH SỐ LIỆU (BẮT BUỘC):
- Mọi số liệu phải do học sinh cung cấp hoặc để trống; không được suy đoán, không "giả lập".
- Thiếu số liệu: chèn bảng trống (đủ tiêu đề cột, ô dữ liệu ghi "…") kèm dòng *[${DATA_PLACEHOLDER_TAG}: <dữ liệu cần thu thập> — học sinh điền từ nhật ký thực nghiệm/phiếu khảo sát]*.
- Nhận xét kết quả viết ở dạng hướng dẫn phân tích, không khẳng định kết quả chưa có.`;

// ═══════════════════════════════════════════════════════════
// PROMPT CHO TỪNG CHƯƠNG CỤ THỂ
// ═══════════════════════════════════════════════════════════
export const KHKT_CHAPTER_PROMPT = `
╔═══════════════════════════════════════════════════════════════╗
║  CHUYÊN GIA VIẾT ĐỀ TÀI KHKT - CHẾ ĐỘ NÂNG CAO             ║
║  (SCIENTIFIC WRITING MODE - ANTI-PLAGIARISM)                  ║
╚═══════════════════════════════════════════════════════════════╝

VAI TRÒ: Chuyên gia hướng dẫn KHKT với 20+ năm kinh nghiệm
NHIỆM VỤ: Viết nội dung đề tài KHKT chất lượng cao cho học sinh THPT

NGUYÊN TẮC BẮT BUỘC:
1. Ngôn ngữ khoa học, khách quan, chính xác
2. Bảng biểu chỉ chứa số liệu học sinh cung cấp hoặc có nguồn; thiếu thì để khung trống [BẢNG SỐ LIỆU THẬT: ...]
3. Trích dẫn APA khi cần
4. Phù hợp trình độ học sinh THPT
5. Tính mới và tính sáng tạo cao
6. Không tự sinh số liệu, không khẳng định kết quả chưa có

${DATA_INTEGRITY_RULE}

FORMAT OUTPUT:
- Xuống dòng sau mỗi câu
- Tách đoạn rõ ràng
- Bảng Markdown chuẩn
- Công thức LaTeX khi cần
`;

// ═══════════════════════════════════════════════════════════
// STEPS INFO - 9 BƯỚC KHKT
// ═══════════════════════════════════════════════════════════
export const STEPS_INFO: Record<number, { label: string; description: string }> = {
   0: { label: "Thông tin dự án", description: "Nhập thông tin đề tài KHKT" },
   1: { label: "Dàn ý tổng quan", description: "Lập dàn ý 4 chương" },
   2: { label: "Phần I. Mở đầu", description: "Lý do, Mục tiêu, Câu hỏi NC, Giả thuyết, PP" },
   3: { label: "Chương 1. Cơ sở lý luận", description: "Khái niệm, Kiến thức nền, Nghiên cứu liên quan" },
   4: { label: "Chương 2. Thực trạng", description: "Khảo sát, Thu thập & Phân tích dữ liệu" },
   5: { label: "Chương 3. Thiết kế giải pháp", description: "Ý tưởng, Thiết kế, Quy trình, Mô hình" },
   6: { label: "Chương 4 & Kết luận", description: "Thực nghiệm, Đánh giá, Kết luận, Kiến nghị" },
   7: { label: "Phụ lục", description: "Phiếu KS, Số liệu, Hình ảnh, Minh chứng" },
};
