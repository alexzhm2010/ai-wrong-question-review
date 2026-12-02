"use client";

import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/ui/back-button";
import {
  BarChart3, Target, GitBranch, FileText, House, LayoutDashboard, Loader2, AlertCircle,
} from "lucide-react";
import Link from "next/link";
import { apiClient } from "@/lib/api-client";
import type { StatsDashboardData } from "@/types/api";
import { OverviewPanel } from "@/components/stats/overview-panel";
import { BlindspotPanel } from "@/components/stats/blindspot-panel";
import { KnowledgeMapPanel } from "@/components/stats/knowledge-map-panel";
import { WeeklyReportCard } from "@/components/stats/weekly-report-card";

export default function StatsPage() {
  const [data, setData] = useState<StatsDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("blindspot");

  useEffect(() => {
    apiClient.get<StatsDashboardData>("/api/stats/dashboard")
      .then(setData)
      .catch((e) => setError(String(e?.message || e || "加载失败")))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="container mx-auto px-4 py-6 max-w-6xl">
      <div className="flex items-center gap-4 mb-6">
        <BackButton fallbackUrl="/" />
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BarChart3 className="h-7 w-7" />
            统计中心
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            看清复习进度 · 聚焦重点 · 扫清知识盲点
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Link href="/mastery">
            <Button variant="outline" size="sm">掌握度</Button>
          </Link>
          <Link href="/">
            <Button variant="ghost" size="icon">
              <House className="h-5 w-5" />
            </Button>
          </Link>
        </div>
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 py-20 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span className="text-sm">正在汇总学情数据…</span>
        </div>
      )}

      {error && !loading && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center">
          <AlertCircle className="mx-auto h-6 w-6 text-red-600" />
          <p className="mt-2 text-sm text-red-700">统计加载失败：{error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => window.location.reload()}>
            重试
          </Button>
        </div>
      )}

      {data && !loading && (
        <Tabs value={tab} onValueChange={setTab} className="w-full">
          <TabsList className="grid w-full grid-cols-2 md:grid-cols-4 mb-6 h-auto">
            <TabsTrigger value="overview" className="flex items-center gap-1.5 py-2.5 text-xs md:text-sm">
              <LayoutDashboard className="h-4 w-4" />
              学情总览
            </TabsTrigger>
            <TabsTrigger value="blindspot" className="flex items-center gap-1.5 py-2.5 text-xs md:text-sm">
              <Target className="h-4 w-4" />
              盲点诊断
            </TabsTrigger>
            <TabsTrigger value="map" className="flex items-center gap-1.5 py-2.5 text-xs md:text-sm">
              <GitBranch className="h-4 w-4" />
              知识点地图
            </TabsTrigger>
            <TabsTrigger value="report" className="flex items-center gap-1.5 py-2.5 text-xs md:text-sm">
              <FileText className="h-4 w-4" />
              学情周报
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <OverviewPanel data={data.overview} subjects={data.subjects} onGoBlindspot={() => setTab("blindspot")} />
          </TabsContent>
          <TabsContent value="blindspot">
            <BlindspotPanel data={data.blindspot} />
          </TabsContent>
          <TabsContent value="map">
            <KnowledgeMapPanel data={data.knowledgeMap} />
          </TabsContent>
          <TabsContent value="report">
            <WeeklyReportCard data={data.weeklyReport} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
