/**
 * 统计中心统一聚合接口 /api/stats/dashboard。
 *
 * 一次请求把四个板块（学情总览 / 盲点诊断 / 知识点地图 / 学情周报）所需数据
 * 全部算好返回，前端不再发 N 次往返；同时统一掌握口径：
 *   掌握 = correctStreak >= 1（答对就算会，与 mastery.ts、review-plan.ts 完全一致）
 *   归档 = masteryLevel >= 3，不参与任何"待复习/盲点"统计
 *
 * 绝不拉 originalImageUrl（base64 原图，单张可达 500KB）：统计只用计数与文本。
 */
import { restJson } from "../core";
import { apiError, json, type RouteContext, type RouteHandler } from "../http";
import { bandOf, isArchived } from "../../mastery";
import {
  correctRedoRemainingDays,
  wrongRedoRemainingDays,
} from "../../review-plan";

/** KnowledgeTag.subject 存的是英文 key，这里映射成中文展示名 */
const SUBJECT_LABEL: Record<string, string> = {
  math: "数学", physics: "物理", chemistry: "化学", biology: "生物",
  politics: "政治", chinese: "语文", english: "英语", history: "历史", geography: "地理",
};
function subjectLabel(key?: string | null): string {
  if (!key) return "未分类";
  return SUBJECT_LABEL[key] || key;
}

/** 题干去公式，取一小段用于列表识别 */
function brief(text?: string | null, len = 42): string {
  const s = (text || "")
    .replace(/\$[^$]*\$/g, " ")
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/[{}$\\^_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > len ? `${s.slice(0, len)}…` : s;
}

/** 兼容 "2026-11-29 14:08:39.437004+00" 这种非标准 ISO 时间戳 */
function parseTime(s?: string | null): number {
  if (!s) return NaN;
  let t = Date.parse(s);
  if (!Number.isFinite(t)) t = Date.parse(s.replace(" ", "T"));
  return t;
}

/** 自然周（周一 00:00 ~ 周日 23:59，本地时区） */
function weekRange(now = new Date()): { start: number; end: number; startLabel: string; endLabel: string } {
  const d = new Date(now);
  const day = d.getDay(); // 0=周日
  const back = day === 0 ? 6 : day - 1;
  const monday = new Date(d);
  monday.setDate(d.getDate() - back);
  monday.setHours(0, 0, 0, 0);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  sunday.setHours(23, 59, 59, 999);
  const label = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  return { start: monday.getTime(), end: sunday.getTime(), startLabel: label(monday), endLabel: label(sunday) };
}

interface ItemLite {
  id: string;
  subjectId?: string | null;
  questionText?: string | null;
  ocrText?: string | null;
  shortCode?: string | null;
  wrongCount?: number | null;
  correctCount?: number | null;
  correctStreak?: number | null;
  masteryLevel?: number | null;
  lastResult?: string | null;
  lastAttemptAt?: string | null;
  createdAt?: string | null;
  knowledgePoints?: string | null;
  tags?: Array<{ id?: string; name?: string; subject?: string; parentId?: string | null }>;
}

/**
 * 一道题的知识点（含 subject 与标签 id）：优先关联标签，其次 knowledgePoints JSON。
 * fallback subject 用题目自己的学科 key 补上——大部分题目的知识点存在
 * knowledgePoints 字符串里（无学科字段），若不补，知识点地图会全部堆到「未分类」。
 * tagId 用于向上追溯标签树、定位第 3 层分类。
 */
function knowledgeOf(item: ItemLite, subjectKey = ""): Array<{ name: string; subject: string; tagId?: string }> {
  const fromTags = (item.tags || [])
    .map((t) => ({
      name: String(t?.name || "").trim(),
      subject: subjectLabel(String((t as any)?.subject || "").trim() || subjectKey),
      tagId: t?.id ? String(t.id) : undefined,
    }))
    .filter((x) => x.name);
  if (fromTags.length) {
    const seen = new Set<string>();
    return fromTags.filter((x) => (seen.has(x.name) ? false : (seen.add(x.name), true)));
  }
  if (!item.knowledgePoints) return [];
  try {
    const raw = JSON.parse(item.knowledgePoints);
    if (Array.isArray(raw)) {
      const seen = new Set<string>();
      return raw
        .map((x) => String(typeof x === "string" ? x : x?.name || "").trim())
        .filter((name) => name && !seen.has(name) && !!seen.add(name))
        .map((name) => ({ name, subject: subjectLabel(subjectKey) }));
    }
  } catch {
    /* 非 JSON 忽略 */
  }
  return [];
}

const ITEM_FIELDS = [
  "id", "subjectId", "questionText", "ocrText", "shortCode",
  "wrongCount", "correctCount", "correctStreak", "masteryLevel",
  "lastResult", "lastAttemptAt", "createdAt", "knowledgePoints",
].join(",");

async function handleStatsDashboard(ctx: RouteContext): Promise<Response | null> {
  if (ctx.parts[0] !== "stats" || ctx.parts[1] !== "dashboard") return null;
  if (ctx.method !== "GET") return apiError(405, "Method not allowed");

  try {
    const [rawItems, subjects, links, tags, papers, examItems] = await Promise.all([
      restJson<any[]>(`/ErrorItem?select=${ITEM_FIELDS}&limit=5000`).catch(() => []),
      restJson<any[]>("/Subject?select=id,name&limit=500").catch(() => []),
      restJson<any[]>("/_ErrorItemToKnowledgeTag?select=A,B&limit=20000").catch(() => []),
      restJson<any[]>("/KnowledgeTag?select=id,name,subject,parentId&limit=5000").catch(() => []),
      restJson<any[]>("/ExamPaper?select=code,score,correctCount,itemCount,submittedAt&limit=500").catch(() => []),
      restJson<any[]>("/ExamPaperItem?select=paperCode,errorItemId,verdict,judgedAt&limit=5000").catch(() => []),
    ]);

    // 装配标签到题目
    const tagById = new Map<string, any>((tags || []).map((t) => [t.id, t]));
    const linksByItem = new Map<string, any[]>();
    for (const l of links || []) {
      const arr = linksByItem.get(l.A) || [];
      const t = tagById.get(l.B);
      if (t) arr.push(t);
      linksByItem.set(l.A, arr);
    }
    const items: ItemLite[] = (rawItems || []).map((it) => ({ ...it, tags: linksByItem.get(it.id) || [] }));

    const subjectName = new Map<string, string>((subjects || []).map((s) => [s.id, s.name]));
    const nameOf = (id?: string | null) => (id ? subjectName.get(id) || "未分类" : "未分类");

    const active = items.filter((i) => !isArchived(i));
    const archived = items.length - active.length;
    const mastered = active.filter((i) => Number(i.correctStreak || 0) >= 1).length;
    const neverDone = active.filter((i) => !i.lastResult).length;
    const wrongNotFixed = active.filter(
      (i) => Number(i.wrongCount || 0) >= 1 && Number(i.correctStreak || 0) < 1,
    ).length;

    // 活跃天数（按真实作答时间）
    const activeDays = new Set(
      active.map((i) => i.lastAttemptAt).filter(Boolean).map((s) => s!.slice(0, 10)),
    ).size;
    const denominator = active.length - neverDone;
    const masteryRate = denominator > 0 ? Math.round((mastered / denominator) * 1000) / 10 : 0;

    // ---- 分学科 ----
    const bySubject = new Map<string, { total: number; neverDone: number; wrongNotFixed: number; mastered: number }>();
    for (const i of active) {
      const key = nameOf(i.subjectId);
      const cur = bySubject.get(key) || { total: 0, neverDone: 0, wrongNotFixed: 0, mastered: 0 };
      cur.total++;
      if (!i.lastResult) cur.neverDone++;
      if (Number(i.wrongCount || 0) >= 1 && Number(i.correctStreak || 0) < 1) cur.wrongNotFixed++;
      if (Number(i.correctStreak || 0) >= 1) cur.mastered++;
      bySubject.set(key, cur);
    }
    const subjectStats = [...bySubject.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.total - a.total);

    // ---- 盲点①：从没做过，按学科聚合（附示例 id，供点进去列题）----
    const neverMap = new Map<string, { subjectId: string; subjectName: string; count: number; ids: string[] }>();
    for (const i of active.filter((x) => !x.lastResult)) {
      const key = i.subjectId || "__none__";
      const cur = neverMap.get(key) || { subjectId: i.subjectId || "", subjectName: nameOf(i.subjectId), count: 0, ids: [] };
      cur.count++;
      if (cur.ids.length < 6) cur.ids.push(i.id);
      neverMap.set(key, cur);
    }
    const neverDoneBySubject = [...neverMap.values()].sort((a, b) => b.count - a.count);

    // ---- 盲点②：错过没翻盘（按错次降序，取前 30）----
    const wrongNotFixedList = active
      .filter((i) => Number(i.wrongCount || 0) >= 1 && Number(i.correctStreak || 0) < 1)
      .sort((a, b) => Number(b.wrongCount || 0) - Number(a.wrongCount || 0))
      .slice(0, 30)
      .map((i) => ({
        id: i.id,
        brief: brief(i.questionText || i.ocrText),
        wrongCount: Number(i.wrongCount || 0),
        subjectName: nameOf(i.subjectId),
      }));

    // ---- 盲点④：复习节奏（到期可重做 / 冷却中）----
    let dueToday = 0;
    let cooldown = 0;
    for (const i of active) {
      if (Number(i.correctStreak || 0) >= 1) continue; // 已掌握不进复习
      const wrongRem = wrongRedoRemainingDays(i as any);
      const correctRem = correctRedoRemainingDays(i as any);
      const rem = wrongRem !== null ? wrongRem : correctRem;
      if (rem === null) continue; // 没做过：由新题通道覆盖，不算"到期"
      if (rem <= 0) dueToday++;
      else cooldown++;
    }

    // ---- 标签树：把第 4 级叶子知识点上卷到第 3 层分类 ----
    // KnowledgeTag 是 parentId 树：学科(1)→…→分类(3)→叶子知识点(4)。
    // 一道题的知识点（叶子）→ 它的直接父节点即「第 3 层分类」；气泡按分类聚合，
    // 分类下保留第 4 级知识点明细 children。找不到父/无关联时退化为叶子自身。
    // 复用上方装配题目时建立的 tagById（含 parentId 字段）
    const categoryOf = (k: { name: string; subject: string; tagId?: string }): { name: string; subject: string } => {
      const node = (k.tagId && tagById.get(k.tagId)) || null;
      if (node?.parentId) {
        const parent = tagById.get(String(node.parentId));
        if (parent?.name) {
          return {
            name: String(parent.name).trim(),
            subject: parent.subject ? subjectLabel(String(parent.subject)) : k.subject,
          };
        }
      }
      // 无关联标签（knowledgePoints 文本兜底）：用叶子自身作为分类
      return { name: k.name, subject: k.subject };
    };

    // 四档口径：new 未做 / weak 做错没答对过 / steady 会过又忘了 / mastered 答对过(熟练度≥1)
    type Band4 = { total: number; newCount: number; weak: number; steady: number; mastered: number; itemIds: string[] };
    const empty4 = (): Band4 => ({ total: 0, newCount: 0, weak: 0, steady: 0, mastered: 0, itemIds: [] });
    type Cat3 = Band4 & { name: string; subject: string; children: Array<Band4 & { name: string }> };

    // 分类聚合（气泡用）：key = subject|categoryName
    const catMap = new Map<string, Cat3>();
    for (const i of active) {
      const band = bandOf(i as any);
      for (const k of knowledgeOf(i, nameOf(i.subjectId))) {
        const cat = categoryOf(k);
        const key = `${cat.subject}|${cat.name}`;
        const cur: Cat3 = catMap.get(key) || { ...empty4(), name: cat.name, subject: cat.subject, children: [] };
        cur.total++;
        if (i.id) cur.itemIds.push(String(i.id));
        if (band === "mastered") cur.mastered++;
        else if (band === "steady") cur.steady++;
        else if (band === "weak") cur.weak++;
        else cur.newCount++;
        // 第 4 级叶子明细
        let child = cur.children.find((c) => c.name === k.name);
        if (!child) {
          child = { ...empty4(), name: k.name };
          cur.children.push(child);
        }
        child.total++;
        if (i.id) child.itemIds.push(String(i.id));
        if (band === "mastered") child.mastered++;
        else if (band === "steady") child.steady++;
        else if (band === "weak") child.weak++;
        else child.newCount++;
        catMap.set(key, cur);
      }
    }
    // 掌握进度只算当前已掌握(mastered)，「会过又忘了」(steady) 不算进度——它退步了
    const progressOf = (t: Band4) => t.total > 0 ? t.mastered / t.total : 0;
    const allCats = [...catMap.values()]
      .filter((t) => t.total >= 2) // 只出现过 1 次的分类，四档分布会误导
      .map((t) => ({
        ...t,
        rate: Math.round((t.mastered / t.total) * 1000) / 10,
        progress: Math.round(progressOf(t) * 1000) / 10,
        children: t.children
          .map((c) => ({ ...c, rate: c.total > 0 ? Math.round((c.mastered / c.total) * 1000) / 10 : 0,
            progress: Math.round(progressOf(c) * 1000) / 10 }))
          .sort((a, b) => a.progress - b.progress || b.total - a.total),
      }))
      .sort((a, b) => a.progress - b.progress || b.weak - a.weak || b.total - a.total);

    // 薄弱榜仍按第 4 级叶子知识点（保留原有诊断粒度）：从分类 children 摊平
    const leafFlat = allCats.flatMap((c) => c.children.map((ch) => ({ ...ch, subject: c.subject })));
    let weakTags = leafFlat
      .filter((t) => t.total >= 2)
      .sort((a, b) => a.progress - b.progress || b.weak - a.weak || b.total - a.total)
      .slice(0, 10)
      .map((t) => ({ ...t, subjectLabel: subjectLabel(t.subject), itemIds: t.itemIds }));

    // 知识点地图：按学科分组的树（气泡 = 第 3 层分类，tags[].children = 第 4 级知识点）
    const mapBySubject = new Map<string, typeof allCats>();
    for (const t of allCats) {
      const arr = mapBySubject.get(t.subject) || [];
      arr.push(t);
      mapBySubject.set(t.subject, arr);
    }
    const knowledgeMap = [...mapBySubject.entries()]
      .map(([subject, list]) => {
        const total = list.reduce((s, x) => s + x.total, 0);
        const mastered = list.reduce((s, x) => s + x.mastered, 0);
        const steady = list.reduce((s, x) => s + x.steady, 0);
        const weak = list.reduce((s, x) => s + x.weak, 0);
        const newCount = list.reduce((s, x) => s + x.newCount, 0);
        const progress = total > 0 ? Math.round((mastered / total) * 1000) / 10 : 0;
        return {
          subject,
          total,
          newCount,
          weak,
          steady,
          mastered,
          progress,
          rate: total > 0 ? Math.round((mastered / total) * 1000) / 10 : 0,
          tags: list.map((x) => ({
            name: x.name, total: x.total, newCount: x.newCount, weak: x.weak,
            steady: x.steady, mastered: x.mastered, progress: x.progress, rate: x.rate,
            itemIds: x.itemIds,
            children: x.children.map((c) => ({
              name: c.name, total: c.total, newCount: c.newCount, weak: c.weak,
              steady: c.steady, mastered: c.mastered, progress: c.progress, rate: c.rate,
              itemIds: c.itemIds,
            })),
          })),
        };
      })
      .sort((a, b) => a.progress - b.progress || b.total - a.total);

    // ---- 学情周报（自然周）----
    const wk = weekRange();
    const inWeek = (t: number) => Number.isFinite(t) && t >= wk.start && t <= wk.end;
    const papersSubmitted = (papers || []).filter((p) => inWeek(parseTime(p.submittedAt))).length;
    const weekJudged = (examItems || []).filter((e) => inWeek(parseTime(e.judgedAt)) && !!e.verdict);
    const questionsAnswered = weekJudged.length;
    const correct = weekJudged.filter((e) => e.verdict === "correct" || e.verdict === "mastered").length;
    const wrong = weekJudged.filter((e) => e.verdict === "wrong").length;
    const blank = weekJudged.filter((e) => e.verdict === "blank").length;
    const accuracy = questionsAnswered > 0 ? Math.round((correct / questionsAnswered) * 1000) / 10 : 0;
    // 新掌握：本周有作答、且当前已达掌握线的题（近似：无历史快照，以当前状态回填）
    const newMastered = active.filter(
      (i) => Number(i.correctStreak || 0) >= 1 && inWeek(parseTime(i.lastAttemptAt)),
    ).length;

    return json({
      overview: {
        total: items.length,
        archived,
        active: active.length,
        neverDone,
        wrongNotFixed,
        mastered,
        masteryRate,
        activeDays,
        thisWeekAnswered: questionsAnswered,
      },
      subjects: subjectStats,
      blindspot: {
        neverDoneBySubject,
        wrongNotFixed: wrongNotFixedList,
        weakTags,
        dueToday,
        cooldown,
      },
      knowledgeMap,
      weeklyReport: {
        weekStart: wk.startLabel,
        weekEnd: wk.endLabel,
        papersSubmitted,
        questionsAnswered,
        correct,
        wrong,
        blank,
        accuracy,
        newMastered,
        weakTop3: weakTags.slice(0, 3).map((t) => t.name),
        totalMastered: mastered,
        totalItems: items.length,
      },
    });
  } catch (e: any) {
    return apiError(500, `统计加载失败: ${String(e?.message || e || "").slice(0, 120)}`);
  }
}

export const STATS_DASHBOARD_HANDLERS: RouteHandler[] = [handleStatsDashboard];
