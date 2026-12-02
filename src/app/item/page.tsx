"use client";

import { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { invalidateListSnapshots, patchListSnapshots, readListOrigin } from "@/lib/list-cache";
import { dropThumb } from "@/lib/image-cache";
import { useQueryId } from "@/lib/use-query-id";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, CheckCircle, XCircle, RefreshCw, Trash2, Edit, Save, X, Eye, EyeOff, ImageIcon, ImagePlus, PencilLine } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { ReferenceAnswer } from "@/components/reference-answer";
import { TagInput } from "@/components/tag-input";
import { GRADE_SEMESTER_OPTIONS, GRADE_SEMESTER_UNSET, normalizeGradeSemester } from "@/lib/grade-options";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient, ApiError } from "@/lib/api-client";
import { frontendLogger } from "@/lib/frontend-logger";
import { UserProfile, Notebook } from "@/types/api";
import { inferSubjectFromName } from "@/lib/knowledge-tags";
import { getMistakeStatusLabel, normalizeMistakeStatusForSave } from "@/lib/mistake-status";
import { reconcileMistakeFields, sanitizeMistakeText } from "@/lib/ai/response-guard";
import { buildReanswerRequestBody } from "@/lib/reanswer-request";
import type { ReanswerQuestionResult } from "@/lib/ai/types";
import { NotebookSelector } from "@/components/notebook-selector";
import { GeogebraDemo } from "@/components/geogebra-demo";
import { GeogebraEntry } from "@/components/geogebra-entry";
import { shouldShowGeogebra } from "@/lib/geogebra-subject";
import { toast } from "@/lib/toast";
import { ImageReplaceDialog } from "@/components/image-replace-dialog";
import { ImageEditor } from "@/components/image-editor";
import { dropImages, imageSrc, putImage } from "@/lib/storage";
import { hardNavigate, PAPERS_HOME } from "@/lib/navigation";
import { isPaperBackPath } from "@/lib/paper-archive";
import { isArchived, toggleArchiveLevel } from "@/lib/mastery";
import { RatingStars } from "@/components/rating-stars";

interface KnowledgeTag {
    id: string;
    name: string;
}

interface ErrorItemDetail {
    id: string;
    questionText: string;
    answerText: string;
    analysis: string;
    /** 必备知识点精讲：把解题所需知识讲透的详细讲解，旧题可为 null */
    knowledgeDetail?: string | null;
    wrongAnswerText?: string | null;
    mistakeAnalysis?: string | null;
    mistakeStatus?: string | null;
    knowledgePoints: string; // 保留兼容旧数据
    tags: KnowledgeTag[]; // 新的标签关联
    masteryLevel: number;
    /** 认可度评分 0~5，纯标识字段 */
    rating?: number;
    originalImageUrl: string;
    referenceImageUrl?: string | null;
    wrongAnswerImageUrl?: string | null;
    userNotes: string | null;
    subjectId?: string | null;
    subject?: {
        id: string;
        name: string;
    } | null;
    gradeSemester?: string | null;
    geogebraCommands?: string | null;
    /** 作答统计：列表卡片与掌握度判断要用，详情接口也会带回来 */
    wrongCount?: number;
    correctCount?: number;
    correctStreak?: number;
}

export default function ErrorDetailPage() {
    const params = useQueryId();
    const router = useRouter();
    const { t, language } = useLanguage();
    const [item, setItem] = useState<ErrorItemDetail | null>(null);
    const [loading, setLoading] = useState(true);
    const [isEditingNotes, setIsEditingNotes] = useState(false);
    const [notesInput, setNotesInput] = useState("");
    const [isImageViewerOpen, setIsImageViewerOpen] = useState(false);
    const [replacingImage, setReplacingImage] = useState(false);
    /** 选完图后进入编辑器，导出结果再落库 */
    /**
     * 图片编辑器当前的目标图。
     * fromExisting=true：编辑的是数据库里已保存的那张，不需要再打开系统相册；
     * 这时若用户什么都没改就点「完成」，应当直接关闭，避免把照片重新编码一遍、
     * 再白白写一次库（反复 JPEG 压缩会掉画质）。
     */
    const [imageEdit, setImageEdit] = useState<{ src: string; fromExisting: boolean } | null>(null);
    const [savingImage, setSavingImage] = useState(false);
    const [isEditingTags, setIsEditingTags] = useState(false);
    const [tagsInput, setTagsInput] = useState<string[]>([]);
    const [isEditingMetadata, setIsEditingMetadata] = useState(false);
    const [gradeSemesterInput, setGradeSemesterInput] = useState("");
    const [notebookInput, setNotebookInput] = useState<string | null>(null);

    const [educationStage, setEducationStage] = useState<string | undefined>(undefined);

    const [isAnalyzingGeogebra, setIsAnalyzingGeogebra] = useState(false);
    const [geogebraError, setGeogebraError] = useState<string | null>(null);
    const [showQuestionImage, setShowQuestionImage] = useState(false);
    const [showReferenceImage, setShowReferenceImage] = useState(false);
    const [showOwnImage, setShowOwnImage] = useState(false);
    const [showFloatingQuestion, setShowFloatingQuestion] = useState(false);
    const questionRef = useRef<HTMLDivElement>(null);
    /** 从练习试卷的题目点进来时，返回按钮要回到那张卷，而不是错题本列表 */
    const [fromPaper, setFromPaper] = useState(false);

    useEffect(() => {
        if (typeof window !== "undefined") {
            setFromPaper(new URLSearchParams(window.location.search).get("from") === "paper");
        }
        // Fetch user info for education stage
        apiClient.get<UserProfile>("/api/user")
            .then(user => {
                if (user && user.educationStage) {
                    setEducationStage(user.educationStage);
                }
            })
            .catch(err => console.error("Failed to fetch user info:", err));

        if (params.id) {
            fetchItem(params.id as string);
        }
    }, [params.id]);

    const fetchItem = async (id: string) => {
        try {
            const data = await apiClient.get<ErrorItemDetail>(`/api/error-items/${id}`);
            setItem(data);
            // 列表可能是缓存的：把改过的字段同步回去，返回时既秒开又不显示旧内容
            patchListSnapshots(id, {
                questionText: data.questionText,
                knowledgePoints: data.knowledgePoints,
                tags: data.tags,
                masteryLevel: data.masteryLevel,
                rating: data.rating,
                wrongCount: data.wrongCount,
                correctCount: data.correctCount,
                correctStreak: data.correctStreak,
            });
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.loadFailed || 'Failed to load item');
            // 试卷里的题目若已被删除，回来源试卷；不要无故把人扔到错题本列表
            if (typeof window !== "undefined") {
                const q = new URLSearchParams(window.location.search);
                if (q.get("from") === "paper") {
                    const back = q.get("back");
                    hardNavigate(isPaperBackPath(back) ? back! : PAPERS_HOME);
                    return;
                }
            }
            router.push("/notebooks");
        } finally {
            setLoading(false);
        }
    };

    // 非理科错题不再常驻展示 GeoGebra 卡片；学科未知时仍给一行折叠入口
    const showGeogebraEntry = shouldShowGeogebra(item?.subject?.name ?? null);

    // previousErrors 来自 <GeogebraDemo> 里执行失败的命令列表，用于让 AI 定向修正
    const handleAnalyzeGeogebra = async (previousErrors?: string) => {
        if (!item) return;
        setIsAnalyzingGeogebra(true);
        setGeogebraError(null);
        try {
            const result = await apiClient.post<{
                suitable: boolean;
                commands: string[];
                description: string;
            }>(`/api/error-items/${item.id}/geogebra`, {
                previousErrors: typeof previousErrors === "string" ? previousErrors : "",
            });

            if (result.suitable && result.commands.length > 0) {
                setItem({ ...item, geogebraCommands: JSON.stringify(result.commands) });
            } else {
                setGeogebraError(result.description || "该题目不适合用 GeoGebra 演示");
            }
        } catch (error: any) {
            console.error("GeoGebra analysis failed:", error);
            const msg = error?.data?.message || error?.message || "";
            if (msg.includes("AI_AUTH_ERROR")) {
                setGeogebraError("AI 认证失败，请检查设置");
            } else if (msg.includes("AI_QUOTA_BLOCKED")) {
                setGeogebraError("AI 服务已暂停：免费额度已到期且无可用付费余额，请前往「设置 → AI 提供商」处理");
            } else if (msg.includes("AI_CONNECTION")) {
                setGeogebraError("AI 连接失败，请检查网络");
            } else {
                setGeogebraError("分析失败，请稍后重试");
            }
        } finally {
            setIsAnalyzingGeogebra(false);
        }
    };

    const handleSaveGeogebraCommands = async (commands: string) => {
        if (!item) return;
        await apiClient.put(`/api/error-items/${item.id}`, { geogebraCommands: commands });
        setItem({ ...item, geogebraCommands: commands });
    };

    const toggleMastery = async () => {
        if (!item) return;

        // 「完全掌握」= 真正归档（masteryLevel=3，与批改页一致），之后不再进复习卷；
        // 已归档的点一下则恢复。旧的 level=1 假掌握已废弃。
        const wasArchived = isArchived(item);
        const newLevel = toggleArchiveLevel(item);

        try {
            await apiClient.patch(`/api/error-items/${item.id}/mastery`, { masteryLevel: newLevel });
            setItem({ ...item, masteryLevel: newLevel });
            patchListSnapshots(item.id, { masteryLevel: newLevel });
            toast.info(
                newLevel > 0
                    ? (t.common?.messages?.markMastered || '已完全掌握，之后不再出现在复习卷')
                    : (t.common?.messages?.unmarkMastered || '已恢复，会重新出现在复习卷'),
            );
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.updateFailed || 'Update failed');
        }
    };

    /** 认可度评分：即时 PATCH，乐观更新本地状态与列表缓存；失败回滚。 */
    const handleRatingChange = async (rating: number) => {
        if (!item) return;
        const prev = item.rating || 0;
        setItem({ ...item, rating });
        patchListSnapshots(item.id, { rating });
        try {
            await apiClient.patch(`/api/error-items/${item.id}/rating`, { rating });
        } catch (error) {
            console.error(error);
            setItem({ ...item, rating: prev });
            patchListSnapshots(item.id, { rating: prev });
            toast.error(t.common?.messages?.updateFailed || 'Update failed');
        }
    };

    const deleteItem = async () => {
        if (!item) return;

        const confirmMessage = t.common?.messages?.confirmDelete || 'Are you sure you want to delete this error item?';
        if (!confirm(confirmMessage)) return;

        try {
            await apiClient.delete(`/api/error-items/${item.id}/delete`);
            // 列表缓存里还留着这道题，不清掉返回时会看到「幽灵卡片」
            invalidateListSnapshots();
            toast.success(t.common?.messages?.deleteSuccess || 'Deleted successfully');
            if (item.subjectId) {
                router.push(`/notebook?id=${item.subjectId}`);
            } else {
                router.push('/notebooks');
            }
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.deleteFailed || 'Delete failed');
        }
    };

    /**
     * 返回错题本。
     *
     * 从列表点进来的，浏览器 history 的上一条正是那个列表，所以用 back()：
     * 配合列表页的会话缓存，回去时不会重新拉数据、滚动条也停在原处。
     * 直接打开链接或刷新进来的（没有来源标记）才 push 一个列表地址。
     */
    const goBackToList = () => {
        // 从试卷题目进来的：按 URL 里的 back 整页跳回来源试卷（精确到哪份卷 / 批改还是查看）。
        // back 走白名单校验，非法值兜底回练习试卷，绝不跳去错题本列表。
        if (typeof window !== "undefined") {
            const q = new URLSearchParams(window.location.search);
            if (q.get("from") === "paper") {
                const back = q.get("back");
                hardNavigate(isPaperBackPath(back) ? back! : PAPERS_HOME);
                return;
            }
        }
        const fallback = item?.subjectId ? `/notebook?id=${item.subjectId}` : "/notebooks";
        const origin = readListOrigin();
        const fromThisList =
            !!origin &&
            origin.startsWith("/notebook") &&
            (!item?.subjectId || origin.includes(`id=${item.subjectId}`));
        if (fromThisList && typeof window !== "undefined" && window.history.length > 1) {
            router.back();
            return;
        }
        router.push(fallback);
    };

    const startEditingNotes = () => {        setNotesInput(item?.userNotes || "");
        setIsEditingNotes(true);
    };

    const cancelEditingNotes = () => {
        setIsEditingNotes(false);
        setNotesInput("");
    };

    const startEditingTags = () => {
        if (item) {
            // 优先使用新的 tags 关联
            if (item.tags && item.tags.length > 0) {
                setTagsInput(item.tags.map(t => t.name));
            } else if (item.knowledgePoints) {
                // 回退到旧的 knowledgePoints 字段
                try {
                    const tags = JSON.parse(item.knowledgePoints);
                    setTagsInput(tags);
                } catch (e) {
                    setTagsInput([]);
                }
            } else {
                setTagsInput([]);
            }
            setIsEditingTags(true);
        }
    };

    const saveTagsHandler = async () => {
        try {
            // 直接传递标签名称数组，后端会处理关联
            await apiClient.put(`/api/error-items/${item?.id}`, {
                knowledgePoints: tagsInput, // 后端接收数组
            });

            setIsEditingTags(false);
            await fetchItem(params.id as string);
            toast.success(t.common?.messages?.tagUpdateSuccess || 'Tags updated successfully!');
        } catch (error) {
            console.error("[Frontend] Error updating:", error);
            toast.error(t.common?.messages?.updateFailed || 'Update failed');
        }
    };

    const cancelEditingTags = () => {
        setIsEditingTags(false);
        setTagsInput([]);
    };

    const startEditingMetadata = () => {
        if (item) {
            setNotebookInput(item.subjectId || null);
            setGradeSemesterInput(normalizeGradeSemester(item.gradeSemester));
            setIsEditingMetadata(true);
        }
    };

    const saveMetadataHandler = async () => {
        try {
            await apiClient.put(`/api/error-items/${item?.id}`, {
                subjectId: notebookInput || null,
                gradeSemester: gradeSemesterInput,
            });

            setIsEditingMetadata(false);
            fetchItem(params.id as string);
            toast.success(t.common?.messages?.metaUpdateSuccess || 'Metadata updated successfully!');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.updateFailed || 'Update failed');
        }
    };

    const cancelEditingMetadata = () => {
        setIsEditingMetadata(false);
        setNotebookInput(null);
        setGradeSemesterInput("");
    };

    const [isEditingQuestion, setIsEditingQuestion] = useState(false);
    const [questionInput, setQuestionInput] = useState("");

    const [isEditingAnswer, setIsEditingAnswer] = useState(false);
    const [answerInput, setAnswerInput] = useState("");

    const [isEditingAnalysis, setIsEditingAnalysis] = useState(false);
    const [analysisInput, setAnalysisInput] = useState("");

    const [isEditingDetail, setIsEditingDetail] = useState(false);
    const [detailInput, setDetailInput] = useState("");
    /** 正在为旧题单独生成精讲 */
    const [generatingDetail, setGeneratingDetail] = useState(false);
    /** 正在重新解题（AI 重算答案/解析/精讲） */
    const [reanswering, setReanswering] = useState(false);

    const [isEditingMistake, setIsEditingMistake] = useState(false);
    const [wrongAnswerInput, setWrongAnswerInput] = useState("");
    const [mistakeAnalysisInput, setMistakeAnalysisInput] = useState("");
    const [mistakeStatusInput, setMistakeStatusInput] = useState("unknown");

    /** 分片上传：每片控制在 CHUNK 字符内，绕开华为 ArkWeb 对单次大 body 的阈值限制 */
    const CHUNK_CHARS = 40_000;
    const saveImageInChunks = async (id: string, ref: string) => {
        const uploadId = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        const total = Math.max(1, Math.ceil(ref.length / CHUNK_CHARS));
        for (let seq = 0; seq < total; seq++) {
            const chunk = ref.slice(seq * CHUNK_CHARS, (seq + 1) * CHUNK_CHARS);
            const res = await apiClient.post<{ ok: boolean; done?: boolean; error?: string }>(
                `/api/error-items/${id}/save-image-chunk`,
                { uploadId, seq, total, chunk },
                { timeout: 60_000 },
            );
            if (!res?.ok) throw new Error(`CHUNK_${seq}_FAILED: ${res?.error || "unknown"}`);
        }
    };

    /** 换原图/编辑保存：只写 originalImageUrl，题干/答案/解析一律不动 */
    const saveOriginalImage = async (dataUrl: string) => {
        if (!item) return;
        const previous = item.originalImageUrl;
        const ref = await putImage(dataUrl, { role: "question", ownerId: item.id });
        try {
            // 先试单次 POST（快，夸克/桌面一次成功）。
            await apiClient.post(
                `/api/error-items/${item.id}/save-image`,
                { image: ref },
                { timeout: 180_000 },
            );
        } catch (primaryErr) {
            // 华为 ArkWeb 对大 body 单次请求抛「Failed to fetch」：自动降级分片上传。
            // 分片每片 4 万字符，远低于阈值；服务端收齐后拼接落库（幂等，重复写同一张图无害）。
            frontendLogger.warn("item/image-save", "single POST failed, falling back to chunks", {
                errMsg: primaryErr instanceof Error ? primaryErr.message.slice(0, 200) : "",
                dlSize: ref.length,
            });
            await saveImageInChunks(item.id, ref);
        }
        // 旧图换下来就没用了；inline 下是空实现，换对象存储后才真的删
        if (previous && previous !== ref) void dropImages([previous]);
        setItem({ ...item, originalImageUrl: ref });
        // 卡片背面的缩略图缓存必须一起作废，否则列表里还显示旧照片
        void dropThumb(item.id);
        setShowQuestionImage(true);
        toast.success("图片已保存");
    };

    // --- Question Handlers ---
    const startEditingQuestion = () => {
        if (item) {
            setQuestionInput(item.questionText);
            setIsEditingQuestion(true);
        }
    };

    const saveQuestionHandler = async () => {
        try {
            await apiClient.put(`/api/error-items/${item?.id}`, { questionText: questionInput });
            setIsEditingQuestion(false);
            if (item) {
                setItem({ ...item, questionText: questionInput });
                patchListSnapshots(item.id, { questionText: questionInput });
            }
            toast.success(t.common?.messages?.saveSuccess || 'Saved successfully');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.saveFailed || 'Save failed');
        }
    };

    const cancelEditingQuestion = () => {
        setIsEditingQuestion(false);
        setQuestionInput("");
    };

    // --- Answer Handlers ---
    const startEditingAnswer = () => {
        if (item) {
            setAnswerInput(item.answerText);
            setIsEditingAnswer(true);
        }
    };

    const saveAnswerHandler = async () => {
        try {
            await apiClient.put(`/api/error-items/${item?.id}`, { answerText: answerInput });
            setIsEditingAnswer(false);
            if (item) setItem({ ...item, answerText: answerInput });
            toast.success(t.common?.messages?.saveSuccess || 'Saved successfully');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.saveFailed || 'Save failed');
        }
    };

    const cancelEditingAnswer = () => {
        setIsEditingAnswer(false);
        setAnswerInput("");
    };

    // --- Analysis Handlers ---
    const startEditingAnalysis = () => {
        if (item) {
            setAnalysisInput(item.analysis);
            setIsEditingAnalysis(true);
        }
    };

    const saveAnalysisHandler = async () => {
        try {
            await apiClient.put(`/api/error-items/${item?.id}`, { analysis: analysisInput });
            setIsEditingAnalysis(false);
            if (item) setItem({ ...item, analysis: analysisInput });
            toast.success(t.common?.messages?.saveSuccess || 'Saved successfully');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.saveFailed || 'Save failed');
        }
    };

    const cancelEditingAnalysis = () => {
        setIsEditingAnalysis(false);
        setAnalysisInput("");
    };

    // --- 必备知识点精讲 Handlers ---
    const startEditingDetail = () => {
        if (item) {
            setDetailInput(item.knowledgeDetail || "");
            setIsEditingDetail(true);
        }
    };

    const saveDetailHandler = async () => {
        try {
            await apiClient.put(`/api/error-items/${item?.id}`, { knowledgeDetail: detailInput });
            setIsEditingDetail(false);
            if (item) setItem({ ...item, knowledgeDetail: detailInput });
            toast.success(t.common?.messages?.saveSuccess || 'Saved successfully');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.saveFailed || 'Save failed');
        }
    };

    const cancelEditingDetail = () => {
        setIsEditingDetail(false);
        setDetailInput("");
    };

    /** 旧题补生成：只让 AI 产出精讲，不动题干/答案/解析。 */
    const generateDetail = async () => {
        if (!item || generatingDetail) return;
        setGeneratingDetail(true);
        try {
            const res = await apiClient.post<{ knowledgeDetail: string }>("/api/knowledge-detail", {
                questionText: item.questionText,
                answerText: item.answerText,
                analysis: item.analysis,
                knowledgePoints: (() => {
                    try { return JSON.parse(item.knowledgePoints || "[]"); } catch { return []; }
                })(),
                subject: item.subject?.name || undefined,
                gradeSemester: item.gradeSemester || undefined,
            });
            const detail = (res.knowledgeDetail || "").trim();
            if (!detail) {
                toast.error("AI 未返回精讲内容，请重试");
                return;
            }
            await apiClient.put(`/api/error-items/${item.id}`, { knowledgeDetail: detail });
            setItem({ ...item, knowledgeDetail: detail });
            toast.success("已生成必备知识点精讲");
        } catch (error: any) {
            console.error(error);
            const msg = error?.data?.message || "";
            if (msg.includes("AI_QUOTA_BLOCKED")) {
                toast.error("AI 服务已暂停：免费额度已到期且无可用付费余额，请前往设置处理");
            } else if (msg.includes("AI_AUTH_ERROR") || msg.includes("AI_CONNECTION")) {
                toast.error("AI 连接或认证失败，请检查设置");
            } else {
                toast.error("生成失败，请稍后重试");
            }
        } finally {
            setGeneratingDetail(false);
        }
    };

    /**
     * 重新解题：复用上传校对页的 /api/reanswer，让 AI 依据当前题干重算
     * 答案 / 解析 / 精讲 / 知识点 / 错因。覆盖前确认，避免丢掉人工修改。
     */
    const handleReanswer = async () => {
        if (!item || reanswering) return;
        if (!window.confirm("重新解题会用 AI 重算并覆盖当前的答案、解析、精讲与知识点（原图不变），确定继续吗？")) return;

        setReanswering(true);
        try {
            const requestBody = buildReanswerRequestBody({
                questionText: item.questionText,
                language,
                subject: item.subject?.name || "",
                // 详情页已有题干文本；原图是 base64，体积大且 reanswer 以文本为准，这里不重复上传
                gradeSemester: item.gradeSemester || undefined,
                reasoningMode: "deep",
            });
            const result = await apiClient.post<ReanswerQuestionResult>("/api/reanswer", requestBody, { timeout: 180000 });
            const mistake = reconcileMistakeFields({
                answerText: result.answerText,
                wrongAnswerText: result.wrongAnswerText,
                mistakeAnalysis: result.mistakeAnalysis,
                mistakeStatus: result.mistakeStatus,
            });
            const next: ErrorItemDetail = {
                ...item,
                answerText: result.answerText,
                analysis: result.analysis,
                knowledgeDetail: result.knowledgeDetail ?? item.knowledgeDetail ?? "",
                knowledgePoints: JSON.stringify(result.knowledgePoints || []),
                wrongAnswerText: mistake.wrongAnswerText,
                mistakeAnalysis: mistake.mistakeAnalysis,
                mistakeStatus: mistake.mistakeStatus,
            };

            // 关键：真正写库。校对页的 reanswer 是「上传流程」（题目尚未入库，结果随 finalize 一起存）；
            // 详情页的题目已入库，必须显式 PATCH，否则只改了本地 state，退出重进又读回旧答案。
            // knowledgePoints 列是 text，库里存 JSON 字符串，这里按同格式写。
            await apiClient.put(`/api/error-items/${item.id}`, {
                answerText: next.answerText,
                analysis: next.analysis,
                knowledgeDetail: next.knowledgeDetail,
                knowledgePoints: next.knowledgePoints,
                wrongAnswerText: next.wrongAnswerText,
                mistakeAnalysis: next.mistakeAnalysis,
                mistakeStatus: next.mistakeStatus,
            });

            setItem(next);
            patchListSnapshots(item.id, {
                knowledgePoints: next.knowledgePoints,
                mistakeStatus: next.mistakeStatus,
                wrongCount: item.wrongCount,
                correctCount: item.correctCount,
                correctStreak: item.correctStreak,
            });
            // 解析结论与 AI 提交答案冲突且已高置信校正时，明确告知用户，
            // 避免「答案被悄悄改了」的困惑（v1.31.4）。
            if (result.answerSource === "analysis" && result.answerConflict) {
                toast.success("✅ 答案和解析已更新；原答案与解析结论不一致，已按解析结论校正，请核对");
            } else {
                toast.success(result.degraded
                    ? "深度思考超时，已改用快速模式重新解题，请核对解析"
                    : t.editor?.reanswerSuccess || "✅ 答案和解析已更新");
            }
        } catch (error: any) {
            console.error("Reanswer failed:", error);
            const msg = String(error?.data?.message || error?.message || "");
            if (msg.includes("AI_QUOTA_BLOCKED")) {
                toast.error("AI 服务已暂停：免费额度已到期且无可用付费余额，请前往设置处理");
            } else if (msg.includes("AI_TIMEOUT_ERROR") || msg.includes("STREAM_TIMEOUT") || msg.includes("Request Timeout")) {
                toast.error("重新解题超时，请稍后重试");
            } else if (msg.includes("AI_AUTH_ERROR") || msg.includes("AI_NOT_CONFIGURED")) {
                toast.error("AI 认证失败，请检查设置");
            } else if (msg.includes("AI_CONNECTION")) {
                toast.error("AI 连接失败，请检查网络");
            } else if (msg.includes("AI_RESPONSE_ERROR")) {
                toast.error("AI 返回格式异常，请重试");
            } else {
                toast.error("重新解题失败，请稍后重试");
            }
        } finally {
            setReanswering(false);
        }
    };

    // --- Mistake Analysis Handlers ---
    const startEditingMistake = () => {
        if (item) {
            setWrongAnswerInput(sanitizeMistakeText(item.wrongAnswerText));
            setMistakeAnalysisInput(sanitizeMistakeText(item.mistakeAnalysis));
            setMistakeStatusInput(item.mistakeStatus || "unknown");
            setIsEditingMistake(true);
        }
    };

    // 存量脏数据一键清空：不展示自我纠错文本，也不把它继续留在库里
    const clearMistakeHandler = async () => {
        try {
            await apiClient.put(`/api/error-items/${item?.id}`, {
                wrongAnswerText: "",
                mistakeAnalysis: "",
                mistakeStatus: "unknown",
            });
            setIsEditingMistake(false);
            if (item) {
                setItem({
                    ...item,
                    wrongAnswerText: "",
                    mistakeAnalysis: "",
                    mistakeStatus: "unknown",
                });
            }
            toast.success(t.common?.messages?.saveSuccess || 'Saved successfully');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.saveFailed || 'Save failed');
        }
    };

    const saveMistakeHandler = async () => {
        try {
            const normalizedStatus = normalizeMistakeStatusForSave(
                mistakeStatusInput,
                wrongAnswerInput
            );
            await apiClient.put(`/api/error-items/${item?.id}`, {
                wrongAnswerText: wrongAnswerInput,
                mistakeAnalysis: mistakeAnalysisInput,
                mistakeStatus: normalizedStatus,
            });
            setIsEditingMistake(false);
            if (item) {
                setItem({
                    ...item,
                    wrongAnswerText: wrongAnswerInput,
                    mistakeAnalysis: mistakeAnalysisInput,
                    mistakeStatus: normalizedStatus,
                });
            }
            toast.success(t.common?.messages?.saveSuccess || 'Saved successfully');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.saveFailed || 'Save failed');
        }
    };

    const cancelEditingMistake = () => {
        setIsEditingMistake(false);
        setWrongAnswerInput("");
        setMistakeAnalysisInput("");
        setMistakeStatusInput("unknown");
    };

    const saveNotes = async () => {
        if (!item) return;

        try {
            await apiClient.patch(`/api/error-items/${item.id}/notes`, { userNotes: notesInput });
            setItem({ ...item, userNotes: notesInput });
            setIsEditingNotes(false);
            toast.success(t.common?.messages?.noteSaveSuccess || 'Notes saved successfully');
        } catch (error) {
            console.error(error);
            toast.error(t.common?.messages?.saveFailed || 'Save failed');
        }
    };

    useEffect(() => {
        const handleScroll = () => {
            if (!questionRef.current) return;
            const rect = questionRef.current.getBoundingClientRect();
            if (rect.bottom < -50) {
                setShowFloatingQuestion(true);
            } else {
                setShowFloatingQuestion(false);
            }
        };
        window.addEventListener("scroll", handleScroll, { passive: true });
        handleScroll();
        return () => window.removeEventListener("scroll", handleScroll);
    }, []);

    if (loading) return <div className="p-8 text-center">{t.common.loading}</div>;
    if (!item) return <div className="p-8 text-center">{t.detail.notFound || "Item not found"}</div>;

    // 优先从 tags 关联获取，回退到 knowledgePoints
    let tags: string[] = [];
    if (item.tags && item.tags.length > 0) {
        tags = item.tags.map(t => t.name);
    } else if (item.knowledgePoints) {
        try {
            const parsed = JSON.parse(item.knowledgePoints);
            tags = Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            tags = [];
        }
    }

    return (
        <main className="min-h-screen bg-background">
            <div className="container mx-auto p-4 space-y-6 pb-20">
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                    <div className="flex items-center gap-4">
                        <Button variant="ghost" size="icon" onClick={goBackToList} title={fromPaper ? "返回试卷" : "返回错题本"}>
                            <ArrowLeft className="w-4 h-4" />
                        </Button>
                        <h1 className="text-2xl font-bold">{fromPaper ? "题目解析" : t.detail.title}</h1>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {/* 认可度评分放在「举一反三」左侧；纯标识，点星即时保存 */}
                        <div className="flex items-center gap-1.5 rounded-lg border bg-amber-50/50 px-2 py-1">
                            <RatingStars
                                value={item.rating || 0}
                                onChange={handleRatingChange}
                                size={18}
                            />
                        </div>
                        <Link href={`/practice?id=${item.id}`}>
                            <Button variant="outline" size="sm">
                                <RefreshCw className="mr-2 h-4 w-4" />
                                {t.detail.practice}
                            </Button>
                        </Link>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={handleReanswer}
                            disabled={reanswering}
                            title="让 AI 依据当前题干重新生成答案、解析与精讲（原图不变）"
                        >
                            <RefreshCw className={`mr-2 h-4 w-4 ${reanswering ? "animate-spin" : ""}`} />
                            {reanswering ? "解题中…" : (t.editor?.reanswer || "重新解题")}
                        </Button>
                        <Button
                            size="sm"
                            variant="default"
                            className={isArchived(item) ? "bg-violet-600 hover:bg-violet-700 text-white" : "bg-violet-100 hover:bg-violet-200 text-violet-700 border border-violet-300"}
                            onClick={toggleMastery}
                            title="完全掌握：等同答对并手动归档，之后不再出现在任何复习卷；再次点击可恢复"
                        >
                            <CheckCircle className="mr-2 h-4 w-4" />
                            {isArchived(item) ? t.detail.mastered : t.detail.markMastered}
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={deleteItem}
                            className="text-red-600 hover:text-red-700 hover:bg-red-50"
                        >
                            <Trash2 className="mr-2 h-4 w-4" />
                            {t.detail.delete || "Delete"}
                        </Button>
                    </div>
                </div>

                <Card>
                    <CardHeader><div className="flex justify-between items-center"><CardTitle>{t.detail.question}</CardTitle>{!isEditingQuestion && <Button variant="ghost" size="sm" onClick={startEditingQuestion}><Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}</Button>}</div></CardHeader>
                    <CardContent className="space-y-4">
                        {isEditingQuestion ? (
                            <div className="space-y-3">
                                <Textarea value={questionInput} onChange={e => setQuestionInput(e.target.value)} placeholder="Enter question text..." rows={8} className="w-full font-mono text-sm" />
                                <div className="flex gap-2"><Button size="sm" onClick={saveQuestionHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingQuestion}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button></div>
                            </div>
                        ) : <MarkdownRenderer content={item.questionText} />}

                        <div className="space-y-2">
                            <div className="flex justify-between items-center"><h4 className="text-sm font-semibold">{t.editor?.tags || "Knowledge Tags"}</h4>{!isEditingTags && <Button variant="ghost" size="sm" onClick={startEditingTags}><Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}</Button>}</div>
                            {isEditingTags ? (
                                <div className="space-y-3">
                                    <TagInput value={tagsInput} onChange={setTagsInput} placeholder={t.editor?.tagsPlaceholder || "Enter or select knowledge tags..."} subject={inferSubjectFromName(item.subject?.name || null) || undefined} gradeStage={educationStage} />
                                    <p className="text-xs text-muted-foreground">{t.editor?.tagsHint || "Select from standard or custom tags"}</p>
                                    <div className="flex gap-2"><Button size="sm" onClick={saveTagsHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingTags}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button></div>
                                </div>
                            ) : <div className="flex flex-wrap gap-2">{tags.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}</div>}
                        </div>

                        <div className="space-y-2 pt-4 border-t">
                            <div className="flex justify-between items-center"><h4 className="text-sm font-semibold">{t.detail?.questionInfo || "Question Info"}</h4>{!isEditingMetadata && <Button variant="ghost" size="sm" onClick={startEditingMetadata}><Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}</Button>}</div>
                            {isEditingMetadata ? (
                                <div className="space-y-3">
                                    <div className="space-y-2"><label className="text-sm text-muted-foreground">{t.notebooks?.title || "Notebook"}</label><NotebookSelector value={notebookInput || undefined} onChange={setNotebookInput} /></div>
                                    <div className="space-y-2"><label className="text-sm text-muted-foreground">{t.filter.grade}</label><Select value={gradeSemesterInput || GRADE_SEMESTER_UNSET} onValueChange={val => setGradeSemesterInput(val === GRADE_SEMESTER_UNSET ? "" : val)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value={GRADE_SEMESTER_UNSET}>未设置</SelectItem>{GRADE_SEMESTER_OPTIONS.map(grade => <SelectItem key={grade} value={grade}>{grade}</SelectItem>)}</SelectContent></Select></div>
                                    <div className="flex gap-2"><Button size="sm" onClick={saveMetadataHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingMetadata}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button></div>
                                </div>
                            ) : (
                                <div className="space-y-2 text-sm">
                                    <div className="flex justify-between"><span className="text-muted-foreground">{t.notebooks?.title || "Notebook"}:</span><span className="font-medium">{item.subject?.name || (t.common?.notSet || "Not set")}</span></div>
                                    <div className="flex justify-between"><span className="text-muted-foreground">{t.filter.grade}:</span><span className="font-medium">{normalizeGradeSemester(item.gradeSemester) || (t.common?.notSet || "未设置")}</span></div>
                                </div>
                            )}
                        </div>

                        <div className="pt-3 border-t space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h4 className="text-sm font-semibold">题目原图</h4>
                                <div className="flex items-center gap-1.5">
                                    {item.originalImageUrl && (
                                        /*
                                         * 编辑「已入库的那张图」：不再弹相册，直接把库里的引用
                                         * 交给编辑器。必须做成看得见的主按钮 —— 之前批量导入
                                         * 的「先逐张检查」因为做成 11px 小字，用户完全没发现。
                                         */
                                        <Button
                                            size="sm"
                                            onClick={() => setImageEdit({
                                                src: imageSrc(item.originalImageUrl),
                                                fromExisting: true,
                                            })}
                                        >
                                            <PencilLine className="h-4 w-4 mr-1" />
                                            编辑图片
                                        </Button>
                                    )}
                                    <Button variant={item.originalImageUrl ? "ghost" : "default"} size="sm" onClick={() => setReplacingImage(true)}>
                                        <ImagePlus className="h-4 w-4 mr-1" />
                                        {item.originalImageUrl ? "更换图片" : "上传图片"}
                                    </Button>
                                </div>
                            </div>
                            {item.originalImageUrl ? (
                                <>
                                    <Button variant="outline" size="sm" onClick={() => setShowQuestionImage(!showQuestionImage)} className="flex items-center gap-2">
                                        {showQuestionImage ? <><EyeOff className="h-4 w-4" />隐藏原题图片</> : <><ImageIcon className="h-4 w-4" />查看原题图片</>}
                                    </Button>
                                    {showQuestionImage && <div className="mt-4"><img src={imageSrc(item.originalImageUrl)} alt={t.detail.originalProblem || "Original Problem"} className="w-full rounded-lg border cursor-pointer hover:opacity-90 transition-opacity" onClick={() => setIsImageViewerOpen(true)} /><p className="text-xs text-muted-foreground mt-1 text-center">{t.detail?.clickToEnlarge || "Click to enlarge"}</p></div>}
                                    <p className="text-[11px] text-muted-foreground">
                                        点「编辑图片」可直接裁边、抹掉批改痕迹、搬移选区，改完保存即覆盖这张图，不用重新选照片；拍模糊了再用「更换图片」重拍。题干和解析不受影响
                                    </p>
                                </>
                            ) : (
                                <p className="text-xs text-muted-foreground italic">这道题还没有原图，可以上传一张</p>
                            )}
                        </div>
                    </CardContent>
                </Card>

                <div className="grid gap-6 lg:grid-cols-2">
                    <Card className="border-primary/20">
                        <CardHeader><div className="flex justify-between items-center"><CardTitle className="text-primary">{t.detail.correctAnswer}</CardTitle>{!isEditingAnswer && <Button variant="ghost" size="sm" onClick={startEditingAnswer}><Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}</Button>}</div></CardHeader>
                        <CardContent className="space-y-4">
                            {isEditingAnswer ? (
                                <div className="space-y-3"><Textarea value={answerInput} onChange={e => setAnswerInput(e.target.value)} placeholder="Enter answer..." rows={5} className="w-full font-mono text-sm" /><div className="flex gap-2"><Button size="sm" onClick={saveAnswerHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingAnswer}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button></div></div>
                            ) : <ReferenceAnswer text={item.answerText} className="font-semibold" />}
                            {item.referenceImageUrl && <div className="pt-3"><Button variant="ghost" size="sm" onClick={() => setShowReferenceImage(!showReferenceImage)} className="flex items-center gap-2 text-muted-foreground">{showReferenceImage ? <><EyeOff className="h-4 w-4" />隐藏图片</> : <><ImageIcon className="h-4 w-4" />查看图片</>}</Button>{showReferenceImage && <div className="mt-4"><img src={item.referenceImageUrl} alt="参考图片" className="w-full rounded-lg border cursor-pointer hover:opacity-90 transition-opacity" onClick={() => setIsImageViewerOpen(true)} /><p className="text-xs text-muted-foreground mt-1 text-center">{t.detail?.clickToEnlarge || "Click to enlarge"}</p></div>}</div>}
                        </CardContent>
                    </Card>
                    <Card>
                        <CardHeader><div className="flex justify-between items-center"><CardTitle>{t.editor?.wrongAnswerText || "我的答案"}</CardTitle>{!isEditingMistake && <Button variant="ghost" size="sm" onClick={startEditingMistake}><Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}</Button>}</div></CardHeader>
                        <CardContent className="space-y-4">
                            {isEditingMistake ? (
                                <div className="space-y-4">
                                    <div className="space-y-2"><label className="text-sm text-muted-foreground">{t.editor?.mistakeStatus || "作答状态"}</label><Select value={mistakeStatusInput} onValueChange={setMistakeStatusInput}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="correct">{t.editor?.mistakeStatuses?.correct || "答对了"}</SelectItem><SelectItem value="not_attempted">{t.editor?.mistakeStatuses?.notAttempted || "不会做"}</SelectItem><SelectItem value="wrong_attempt">{t.editor?.mistakeStatuses?.wrongAttempt || "做错了"}</SelectItem><SelectItem value="unknown">{t.editor?.mistakeStatuses?.unknown || "未判断"}</SelectItem></SelectContent></Select></div>
                                    <div className="space-y-2"><label className="text-sm text-muted-foreground">{t.editor?.wrongAnswerText || "错误解答原文"}</label><Textarea value={wrongAnswerInput} onChange={e => setWrongAnswerInput(e.target.value)} rows={5} className="w-full font-mono text-sm" /></div>
                                    <div className="flex gap-2"><Button size="sm" onClick={saveMistakeHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingMistake}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button></div>
                                </div>
                            ) : (
                                <div className="space-y-4">
                                    <Badge variant={item.mistakeStatus === "wrong_attempt" ? "default" : "secondary"}>{getMistakeStatusLabel(item.mistakeStatus, language)}</Badge>
                                    {item.mistakeStatus === "correct" ? <p className="text-sm text-emerald-600">✅ {getMistakeStatusLabel("correct", language)}，无错因</p> : sanitizeMistakeText(item.wrongAnswerText) ? <MarkdownRenderer content={sanitizeMistakeText(item.wrongAnswerText)} /> : <p className="text-sm text-muted-foreground italic">{t.detail?.noMistakeAnalysis || "暂无错误解答"}</p>}
                                    {item.wrongAnswerImageUrl && <div className="pt-3"><Button variant="ghost" size="sm" onClick={() => setShowOwnImage(!showOwnImage)} className="flex items-center gap-2 text-muted-foreground">{showOwnImage ? <><EyeOff className="h-4 w-4" />隐藏图片</> : <><ImageIcon className="h-4 w-4" />查看图片</>}</Button>{showOwnImage && <div className="mt-4"><img src={item.wrongAnswerImageUrl} alt="我的答案图片" className="w-full rounded-lg border cursor-pointer hover:opacity-90 transition-opacity" onClick={() => setIsImageViewerOpen(true)} /><p className="text-xs text-muted-foreground mt-1 text-center">{t.detail?.clickToEnlarge || "Click to enlarge"}</p></div>}</div>}
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </div>

                <div className="grid gap-6 lg:grid-cols-2">
                    <Card className={item.mistakeStatus === "wrong_attempt" ? "" : "lg:col-span-2"}><CardHeader><div className="flex justify-between items-center"><CardTitle>{t.detail.analysis}</CardTitle>{!isEditingAnalysis && <Button variant="ghost" size="sm" onClick={startEditingAnalysis}><Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}</Button>}</div></CardHeader><CardContent>{isEditingAnalysis ? (<div className="space-y-3"><Textarea value={analysisInput} onChange={e => setAnalysisInput(e.target.value)} placeholder="Enter analysis..." rows={12} className="w-full font-mono text-sm" /><div className="flex gap-2"><Button size="sm" onClick={saveAnalysisHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingAnalysis}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button></div></div>) : <MarkdownRenderer content={item.analysis} />}</CardContent></Card>
                    {item.mistakeStatus === "wrong_attempt" && (
                    <Card>
                        <CardHeader><div className="flex justify-between items-center"><CardTitle>{t.detail?.mistakeAnalysis || "错因分析"}</CardTitle><div className="flex items-center gap-1">{!isEditingMistake && sanitizeMistakeText(item.mistakeAnalysis) && <Button variant="ghost" size="sm" onClick={clearMistakeHandler}>清空错因</Button>}{!isEditingMistake && <Button variant="ghost" size="sm" onClick={startEditingMistake}><Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}</Button>}</div></div></CardHeader>
                        <CardContent>{isEditingMistake ? (
                            <div className="space-y-4">
                                <div className="space-y-2"><label className="text-sm text-muted-foreground">{t.editor?.mistakeAnalysis || "错因分析"}</label><Textarea value={mistakeAnalysisInput} onChange={e => setMistakeAnalysisInput(e.target.value)} rows={5} className="w-full font-mono text-sm" placeholder="错在第几步 / 原因类型 / 下次提醒（三行，≤150 字）" /><p className="text-xs text-muted-foreground">建议三行，不要复述解题过程；AI 判定仅供参考。</p></div>
                                <div className="flex gap-2"><Button size="sm" onClick={saveMistakeHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingMistake}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button></div>
                            </div>
                        ) : sanitizeMistakeText(item.mistakeAnalysis) ? <MarkdownRenderer content={sanitizeMistakeText(item.mistakeAnalysis)} /> : <p className="text-sm text-muted-foreground italic">{t.detail?.noMistakeAnalysis || "暂无错因分析"}</p>}</CardContent>
                    </Card>
                    )}
                </div>

                {/* 必备知识点精讲：把解答这道题所需的知识讲透，学生看完即可掌握 */}
                <Card className="border-primary/20">
                    <CardHeader>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <CardTitle className="text-primary">必备知识点精讲</CardTitle>
                            <div className="flex items-center gap-1">
                                {!isEditingDetail && item.knowledgeDetail && item.knowledgeDetail.trim() && (
                                    <Button variant="ghost" size="sm" onClick={startEditingDetail}>
                                        <Edit className="h-4 w-4 mr-1" />{t.common?.edit || "Edit"}
                                    </Button>
                                )}
                                {!isEditingDetail && (
                                    <Button variant="ghost" size="sm" onClick={generateDetail} disabled={generatingDetail}>
                                        <RefreshCw className={`h-4 w-4 mr-1 ${generatingDetail ? "animate-spin" : ""}`} />
                                        {generatingDetail ? "生成中…" : (item.knowledgeDetail?.trim() ? "AI 重新生成" : "AI 生成精讲")}
                                    </Button>
                                )}
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent>
                        {isEditingDetail ? (
                            <div className="space-y-3">
                                <Textarea
                                    value={detailInput}
                                    onChange={e => setDetailInput(e.target.value)}
                                    placeholder="把解答这道题必备的概念、公式、方法与易错点讲清楚，让学生看完就能掌握。支持 Markdown / LaTeX"
                                    rows={14}
                                    className="w-full font-mono text-sm"
                                />
                                <div className="flex gap-2">
                                    <Button size="sm" onClick={saveDetailHandler}><Save className="h-4 w-4 mr-1" />{t.common?.save || "Save"}</Button>
                                    <Button size="sm" variant="outline" onClick={cancelEditingDetail}><X className="h-4 w-4 mr-1" />{t.common?.cancel || "Cancel"}</Button>
                                </div>
                            </div>
                        ) : item.knowledgeDetail && item.knowledgeDetail.trim() ? (
                            <MarkdownRenderer content={item.knowledgeDetail} />
                        ) : (
                            <p className="text-sm text-muted-foreground italic">
                                这道题还没有精讲。点「AI 生成精讲」让 AI 讲透必备知识点，或手动补充。
                            </p>
                        )}
                    </CardContent>
                </Card>

                <div className="space-y-6">
                    {item.geogebraCommands ? (
                        <GeogebraDemo commands={item.geogebraCommands} height={700} showToolBar={true} showAlgebraInput={false} showMenuBar={false} onRegenerate={handleAnalyzeGeogebra} onSaveCommands={handleSaveGeogebraCommands} />
                    ) : showGeogebraEntry ? (
                        <GeogebraEntry
                            onGenerate={() => handleAnalyzeGeogebra()}
                            isAnalyzing={isAnalyzingGeogebra}
                            error={geogebraError}
                        />
                    ) : null}

                    <Card><CardHeader><div className="flex justify-between items-center"><CardTitle>{t.detail.yourNotes}</CardTitle>{!isEditingNotes && <Button variant="ghost" size="sm" onClick={startEditingNotes}><Edit className="h-4 w-4 mr-1" />{t.detail.editNotes || "Edit"}</Button>}</div></CardHeader><CardContent>{isEditingNotes ? (<div className="space-y-3"><Textarea value={notesInput} onChange={e => setNotesInput(e.target.value)} placeholder={t.detail.notesPlaceholder || "Enter your notes..."} rows={5} className="w-full" /><div className="flex gap-2"><Button size="sm" onClick={saveNotes}><Save className="h-4 w-4 mr-1" />{t.common.save || "Save"}</Button><Button size="sm" variant="outline" onClick={cancelEditingNotes}><X className="h-4 w-4 mr-1" />{t.common.cancel || "Cancel"}</Button></div></div>) : <div className="whitespace-pre-wrap">{item.userNotes ? <p className="text-foreground">{item.userNotes}</p> : <p className="text-muted-foreground italic">{t.detail.noNotes}</p>}</div>}</CardContent></Card>
                </div>
            </div>

            {/* Image Viewer Modal */}
            {
                isImageViewerOpen && item?.originalImageUrl && (
                    <div
                        className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
                        onClick={() => setIsImageViewerOpen(false)}
                    >
                        <div className="relative max-w-7xl max-h-full">
                            <button
                                className="absolute -top-12 right-0 text-white hover:text-gray-300 text-lg font-semibold bg-black/50 px-4 py-2 rounded"
                                onClick={() => setIsImageViewerOpen(false)}
                            >
                                {t.detail?.close || '✕ Close'}
                            </button>
                            <img
                                src={imageSrc(item.originalImageUrl)}
                                alt="Full size"
                                className="max-w-full max-h-[90vh] object-contain rounded-lg"
                                onClick={(e) => e.stopPropagation()}
                            />
                            <p className="text-center text-white/70 text-sm mt-4">
                                {t.detail?.clickOutside || 'Click outside to close'}
                            </p>
                        </div>
                    </div>
                )
            }

            {/* 换图分两步：先拍/选，再进编辑器；保存仍走原来的 update 接口 */}
            <ImageReplaceDialog
                open={replacingImage}
                current={item?.originalImageUrl}
                title="更换题目原图"
                actionLabel="继续编辑"
                onClose={() => setReplacingImage(false)}
                onSave={async (dataUrl) => {
                    setReplacingImage(false);
                    setImageEdit({ src: dataUrl, fromExisting: false });
                }}
            />

            <ImageEditor
                open={!!imageEdit}
                imageSrc={imageEdit?.src || ""}
                title={imageEdit?.fromExisting ? "编辑已保存的原图" : "编辑题目原图"}
                subtitle={imageEdit?.fromExisting
                    ? "改完点完成即覆盖数据库里这张图，无需重新选照片"
                    : "裁边、抹掉批改痕迹，保存后替换原图"}
                busy={savingImage}
                /* 已入库的图多半是想擦掉手写痕迹，直接停在抹除，少点一次 */
                initialMode={imageEdit?.fromExisting ? "erase" : "crop"}
                onCancel={() => { if (!savingImage) setImageEdit(null); }}
                onDone={async (dataUrl, changed) => {
                    // 编辑现有图但一笔没动：直接关，不重编码也不写库。
                    // 换图流程不能这么跳 —— 那张图本身就是新的，必须入库。
                    if (imageEdit?.fromExisting && !changed) {
                        setImageEdit(null);
                        return;
                    }
                    setSavingImage(true);
                    try {
                        await saveOriginalImage(dataUrl);
                        setImageEdit(null);
                    } catch (err) {
                        // 保持编辑器打开，用户可以直接重试，不用重新编辑一遍。
                        // 透出真实原因（超时 / 网络 / 服务端错误），否则用户只能
                        // 看到通用的「保存失败」，无法判断下一步该怎么做。
                        let reason = "";
                        if (err instanceof ApiError) {
                            const dataMsg =
                                err.data && typeof err.data === "object" && "message" in err.data
                                    ? String((err.data as { message?: unknown }).message ?? "")
                                    : "";
                            if (err.status === 408 || dataMsg === "AI_TIMEOUT_ERROR") {
                                reason = "图片较大，保存超时，请重试或减少抹除后重试";
                            } else {
                                // 无条件序列化整个 err.data（对象/字符串/HTML 都覆盖），
                                // 并带上状态码，确保华为 WebView 上报 500 时能一次拿到
                                // bridge 返回的原始错误体，避免再次盲猜。
                                let raw: string;
                                if (err.data == null) {
                                    raw = "";
                                } else if (typeof err.data === "string") {
                                    raw = err.data;
                                } else {
                                    try {
                                        raw = JSON.stringify(err.data);
                                    } catch {
                                        raw = String(err.data);
                                    }
                                }
                                const detail = [dataMsg, raw].filter(Boolean).join(" | ").slice(0, 300);
                                reason = `服务端错误(${err.status})${detail ? `：${detail}` : ""}，请稍后重试`;
                            }
                        } else if (err instanceof Error && err.message) {
                            reason = err.message;
                        }
                        if (reason) reason += " ·v1.31.7";
                        toast.error(reason ? `保存失败：${reason}` : "保存失败，请重试");
                        console.error("[item] 保存图片失败", err);
                        // 静默上报到 frontend_logs：华为 WebView 上无法取 console，
                        // 只能靠这里把 500 的真实错误体 + 上下文写回数据库供排查。
                        // 只报标量、不报 base64 内容；键名避开 logger 的敏感词过滤。
                        const e = err as ApiError;
                        let errBody = "";
                        if (e?.data != null) {
                            errBody = typeof e.data === "string"
                                ? e.data.slice(0, 400)
                                : (() => { try { return JSON.stringify(e.data).slice(0, 400); } catch { return ""; } })();
                        }
                        frontendLogger.error("item/image-save", "save failed", {
                            // 注意：升级版本时同步更新此标记，否则诊断日志的版本号会失真
                            appVer: "1.32.2",
                            status: e?.status ?? 0,
                            errMsg: err instanceof Error ? err.message.slice(0, 200) : "",
                            responseBody: errBody,
                            dlSize: typeof dataUrl === "string" ? dataUrl.length : 0,
                            changed: !!changed,
                            fromExisting: !!imageEdit?.fromExisting,
                            itemId: item?.id || "",
                            ua: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 200) : "",
                        });
                    } finally {
                        setSavingImage(false);
                    }
                }}
            />
        </main >
    );
}
