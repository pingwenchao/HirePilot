"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Briefcase,
  Check,
  Code2,
  Compass,
  Eye,
  EyeOff,
  FileCheck2,
  Languages,
  Layers,
  Loader2,
  Mail,
  Megaphone,
  Moon,
  Palette,
  Settings2,
  ShieldCheck,
  Sun,
  TrendingUp,
  X,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { useToast } from "@/components/ToastProvider";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";

interface LandingPageProps {
  onLogin: (email: string, password: string) => Promise<unknown>;
  onRegister: (email: string, password: string, name: string) => Promise<unknown>;
  onStartGuest: (locale: "zh" | "en") => Promise<unknown>;
}

type DemoRole = "product" | "sales" | "engineering";
type DemoOutcome = "verified" | "flagged";

interface DemoDatum {
  roleLabel: string;
  candidateName: string;
  candidateRole: string;
  tier: string;
  score: string;
  tag: string;
  dims: Array<{ label: string; value: string; pct: number }>;
  quote: string;
  source: string;
  followUp: string;
}

const DEMO_CONTENT: Record<"zh" | "en", Record<DemoRole, Record<DemoOutcome, DemoDatum>>> = {
  zh: {
    product: {
      verified: {
        roleLabel: "产品经理",
        candidateName: "陈思远",
        candidateRole: "高级 B2B 产品经理 · 6 年经验",
        tier: "S 档",
        score: "91.5",
        tag: "原文核验通过",
        dims: [
          { label: "岗位匹配与履历", value: "27.5", pct: 92 },
          { label: "方案与方法深度", value: "28.0", pct: 93 },
          { label: "量化业务成果", value: "23.0", pct: 92 },
          { label: "真实性与独立性", value: "13.0", pct: 87 },
        ],
        quote:
          "主导重塑企业版审批流与权限体系，将客户从签约到上线周期由 18 天缩短至 6 天，次年续费率提升 14.2%。",
        source: "简历第 1 页 · 某 SaaS 平台项目经历",
        followUp: "追问建议：上线周期缩短 12 天中，哪些是产品流程改造贡献，哪些是实施团队人力增加带来的？",
      },
      flagged: {
        roleLabel: "产品经理",
        candidateName: "赵某",
        candidateRole: "产品经理 · 4 年经验",
        tier: "C 档",
        score: "46.0",
        tag: "发现注水风险",
        dims: [
          { label: "岗位匹配与履历", value: "16.0", pct: 53 },
          { label: "方案与方法深度", value: "12.0", pct: 40 },
          { label: "量化业务成果", value: "11.0", pct: 44 },
          { label: "真实性与独立性", value: "7.0", pct: 47 },
        ],
        quote:
          "全程负责千万级增长中台规划，推动公司营收翻倍 —— 但正文无个人指标口径、无实验对照组及交付周期说明。",
        source: "真实性校验告警 · 宏大叙事缺少证据锚点",
        followUp: "核验追问：请具体说明你在千万级增长中台中独立拍板的 1 个需求，以及上线前后的基线与归因方法。",
      },
    },
    sales: {
      verified: {
        roleLabel: "大客户销售",
        candidateName: "林嘉敏",
        candidateRole: "KA 客户总监 · 7 年经验",
        tier: "S 档",
        score: "93.0",
        tag: "原文核验通过",
        dims: [
          { label: "行业与客群匹配", value: "28.0", pct: 93 },
          { label: "销售打法与推进", value: "27.5", pct: 92 },
          { label: "业绩与回款达成", value: "24.0", pct: 96 },
          { label: "真实性与独立性", value: "13.5", pct: 90 },
        ],
        quote:
          "2025 财年个人签约 ARR 680 万元（达成率 136%），独立突破 4 家制造业 Top50 标杆客户，平均回款周期 28 天。",
        source: "简历第 1 页 · 2025 业绩摘要",
        followUp: "追问建议：4 家标杆客户中哪一单推进最难？当时关键决策链上的反对者是如何解决的？",
      },
      flagged: {
        roleLabel: "大客户销售",
        candidateName: "周某",
        candidateRole: "区域销售经理 · 3 年经验",
        tier: "C 档",
        score: "42.5",
        tag: "发现注水风险",
        dims: [
          { label: "行业与客群匹配", value: "15.0", pct: 50 },
          { label: "销售打法与推进", value: "11.5", pct: 38 },
          { label: "业绩与回款达成", value: "10.0", pct: 40 },
          { label: "真实性与独立性", value: "6.0", pct: 40 },
        ],
        quote:
          "深度参与华东区年度 3,000 万营收目标并保持行业领先 —— 未区分团队总额与个人实收，亦无客单价或赢单率。",
        source: "真实性校验告警 · 团队业绩混写为个人贡献",
        followUp: "核验追问：在 3,000 万区域总额中，由你本人独立首触并完成商务签约的合同金额是多少？",
      },
    },
    engineering: {
      verified: {
        roleLabel: "研发工程师",
        candidateName: "陆宇轩",
        candidateRole: "高级后端工程师 · 5 年经验",
        tier: "S 档",
        score: "92.0",
        tag: "原文与仓库核验",
        dims: [
          { label: "技术栈与履历", value: "27.5", pct: 92 },
          { label: "系统与架构深度", value: "28.0", pct: 93 },
          { label: "工程与业务影响", value: "22.5", pct: 90 },
          { label: "真实性与原创度", value: "14.0", pct: 93 },
        ],
        quote:
          "主导交易订单链路异步化重构，峰值 QPS 由 3,200 提升至 11,400，P99 延迟下降 58%，故障恢复时长缩短至 40 秒。",
        source: "简历第 2 页 + GitHub 原创提交已核验",
        followUp: "追问建议：异步化重构后如何保证弱网重试场景下的幂等性与最终一致性？",
      },
      flagged: {
        roleLabel: "研发工程师",
        candidateName: "孙某",
        candidateRole: "全栈开发工程师 · 3 年经验",
        tier: "C 档",
        score: "41.0",
        tag: "发现注水风险",
        dims: [
          { label: "技术栈与履历", value: "15.0", pct: 50 },
          { label: "系统与架构深度", value: "11.0", pct: 37 },
          { label: "工程与业务影响", value: "9.5", pct: 38 },
          { label: "真实性与原创度", value: "5.5", pct: 37 },
        ],
        quote:
          "独立从零架构高并发分布式微服务网关并自研 AI Agent 平台 —— 关联仓库 90% 提交为 Fork 模板且无压测基线。",
        source: "真实性校验告警 · 开源模板疑似包装为自研",
        followUp: "核验追问：请打开你提及的网关核心模块，现场拆解限流算法与背压策略的具体实现。",
      },
    },
  },
  en: {
    product: {
      verified: {
        roleLabel: "Product",
        candidateName: "Daniel Chen",
        candidateRole: "Senior B2B Product Manager · 6 yrs",
        tier: "S-Tier",
        score: "91.5",
        tag: "Verbatim Verified",
        dims: [
          { label: "Role & Background", value: "27.5", pct: 92 },
          { label: "Craft & Method", value: "28.0", pct: 93 },
          { label: "Measured Impact", value: "23.0", pct: 92 },
          { label: "Ownership & Proof", value: "13.0", pct: 87 },
        ],
        quote:
          "Redesigned enterprise approval workflows and RBAC, cutting onboarding time from 18 days to 6 days and lifting annual net retention by 14.2%.",
        source: "Page 1 · Enterprise SaaS Experience",
        followUp: "Follow-up: How much of the 12-day cut came from product automation versus dedicated implementation headcount?",
      },
      flagged: {
        roleLabel: "Product",
        candidateName: "Alex R.",
        candidateRole: "Product Manager · 4 yrs",
        tier: "C-Tier",
        score: "46.0",
        tag: "Inflation Flag",
        dims: [
          { label: "Role & Background", value: "16.0", pct: 53 },
          { label: "Craft & Method", value: "12.0", pct: 40 },
          { label: "Measured Impact", value: "11.0", pct: 44 },
          { label: "Ownership & Proof", value: "7.0", pct: 47 },
        ],
        quote:
          "Led multi-million growth platform strategy and doubled company revenue — no baseline metric, control group, or individual deliverable stated.",
        source: "Integrity Check · Broad claim lacks evidence anchor",
        followUp: "Verify: Walk through one specific bet you personally owned, its pre-launch baseline, and how you attributed lift.",
      },
    },
    sales: {
      verified: {
        roleLabel: "Sales",
        candidateName: "Maya Lin",
        candidateRole: "Enterprise Account Director · 7 yrs",
        tier: "S-Tier",
        score: "93.0",
        tag: "Verbatim Verified",
        dims: [
          { label: "Segment Fit", value: "28.0", pct: 93 },
          { label: "Sales Execution", value: "27.5", pct: 92 },
          { label: "Quota & Collections", value: "24.0", pct: 96 },
          { label: "Ownership & Proof", value: "13.5", pct: 90 },
        ],
        quote:
          "Closed $1.9M personal ARR in FY25 (136% quota attainment), landed 4 Fortune 500 manufacturing logos, averaging 28-day collections.",
        source: "Page 1 · FY25 Performance Summary",
        followUp: "Follow-up: Which of the 4 enterprise logos faced the toughest procurement pushback, and how did you unblock it?",
      },
      flagged: {
        roleLabel: "Sales",
        candidateName: "Jordan K.",
        candidateRole: "Regional Sales Manager · 3 yrs",
        tier: "C-Tier",
        score: "42.5",
        tag: "Inflation Flag",
        dims: [
          { label: "Segment Fit", value: "15.0", pct: 50 },
          { label: "Sales Execution", value: "11.5", pct: 38 },
          { label: "Quota & Collections", value: "10.0", pct: 40 },
          { label: "Ownership & Proof", value: "6.0", pct: 40 },
        ],
        quote:
          "Deeply involved in $8M regional revenue target and market leadership — blurs team revenue with personal closed-won bookings.",
        source: "Integrity Check · Team quota framed as individual",
        followUp: "Verify: Of the $8M regional target, how much ARR did you personally source, negotiate, and sign?",
      },
    },
    engineering: {
      verified: {
        roleLabel: "Engineering",
        candidateName: "Ethan Lu",
        candidateRole: "Senior Backend Engineer · 5 yrs",
        tier: "S-Tier",
        score: "92.0",
        tag: "Resume + Repo Verified",
        dims: [
          { label: "Stack & Background", value: "27.5", pct: 92 },
          { label: "System Depth", value: "28.0", pct: 93 },
          { label: "Measured Impact", value: "22.5", pct: 90 },
          { label: "Originality & Proof", value: "14.0", pct: 93 },
        ],
        quote:
          "Led async order pipeline migration, raising peak QPS from 3,200 to 11,400, cutting P99 latency by 58%, and MTTR down to 40 seconds.",
        source: "Page 2 + Verified Original GitHub Commits",
        followUp: "Follow-up: How did you guarantee idempotency and eventual consistency during retry storms?",
      },
      flagged: {
        roleLabel: "Engineering",
        candidateName: "Sam W.",
        candidateRole: "Full-Stack Engineer · 3 yrs",
        tier: "C-Tier",
        score: "41.0",
        tag: "Inflation Flag",
        dims: [
          { label: "Stack & Background", value: "15.0", pct: 50 },
          { label: "System Depth", value: "11.0", pct: 37 },
          { label: "Measured Impact", value: "9.5", pct: 38 },
          { label: "Originality & Proof", value: "5.5", pct: 37 },
        ],
        quote:
          "Architected high-concurrency distributed gateway and custom AI Agent platform from scratch — 90% of repo commits stem from a fork template.",
        source: "Integrity Check · Forked template framed as original",
        followUp: "Verify: Walk through your rate-limiter module and explain the backpressure tradeoffs you actually shipped.",
      },
    },
  },
};

export function LandingPage({ onLogin, onRegister, onStartGuest }: LandingPageProps) {
  const { locale, toggleLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { toast } = useToast();

  const isZh = locale === "zh";

  const [demoRole, setDemoRole] = useState<DemoRole>("product");
  const [demoOutcome, setDemoOutcome] = useState<DemoOutcome>("verified");
  const [blindEnabled, setBlindEnabled] = useState(true);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"login" | "register">("register");
  const [inlineMode, setInlineMode] = useState<"login" | "register">("register");

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [guestSubmitting, setGuestSubmitting] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("hp-reveal-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );
    const elements = document.querySelectorAll(".hp-reveal");
    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!authModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAuthModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authModalOpen]);

  const openModal = (mode: "login" | "register") => {
    setModalMode(mode);
    setAuthModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent, activeMode: "login" | "register") => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (activeMode === "register" && !trimmedName) {
      toast.error(t.authFailedMsg);
      return;
    }
    setSubmitting(true);
    try {
      if (activeMode === "login") {
        await onLogin(email.trim(), password);
      } else {
        await onRegister(email.trim(), password, trimmedName);
      }
      setAuthModalOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.authFailedMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGuest = async () => {
    setGuestSubmitting(true);
    try {
      await onStartGuest(locale);
      setAuthModalOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.authFailedMsg);
    } finally {
      setGuestSubmitting(false);
    }
  };

  const activeDemo = DEMO_CONTENT[locale][demoRole][demoOutcome];
  const isVerified = demoOutcome === "verified";

  const roleCards = isZh
    ? [
        {
          key: "product",
          icon: Compass,
          title: "产品与策略",
          desc: "重点评估需求拆解、商业闭环、指标归因与跨部门推进力。",
          tags: ["场景定义", "指标归因", "推进闭环"],
        },
        {
          key: "sales",
          icon: TrendingUp,
          title: "大客户销售",
          desc: "聚焦签约达成率、大单推进节奏、回款周期与独立拓客证明。",
          tags: ["业绩达成", "大单攻坚", "回款健康"],
        },
        {
          key: "engineering",
          icon: Code2,
          title: "研发与技术",
          desc: "自动结合简历陈述与 GitHub 提交原创度，核验工程深度与架构能力。",
          tags: ["系统深度", "工程影响", "仓库原创度"],
        },
        {
          key: "design",
          icon: Palette,
          title: "设计与创意",
          desc: "围绕设计系统、体验转化证据与研究方法评估作品集真实含金量。",
          tags: ["交互方法", "转化结果", "规范沉淀"],
        },
        {
          key: "marketing",
          icon: Megaphone,
          title: "市场与增长",
          desc: "识别渠道 ROI、品牌活动归因与获客成本优化，剔除模糊曝光数据。",
          tags: ["渠道 ROI", "增长归因", "内容穿透"],
        },
        {
          key: "operations",
          icon: Settings2,
          title: "运营与职能",
          desc: "评估流程搭建、人效提升、风控合规与跨团队协同交付结果。",
          tags: ["流程效率", "风险控制", "跨团队协作"],
        },
      ]
    : [
        {
          key: "product",
          icon: Compass,
          title: "Product",
          desc: "Evaluate problem framing, business metrics, experimentation rigor, and shipping velocity.",
          tags: ["Discovery", "Attribution", "Execution"],
        },
        {
          key: "sales",
          icon: TrendingUp,
          title: "Sales",
          desc: "Separate individual quota attainment, deal velocity, and collections from team totals.",
          tags: ["Quota", "Deal Craft", "Collections"],
        },
        {
          key: "engineering",
          icon: Code2,
          title: "Engineering",
          desc: "Cross-check architectural claims against original GitHub commit authorship and depth.",
          tags: ["Systems", "Impact", "Repo Proof"],
        },
        {
          key: "design",
          icon: Palette,
          title: "Design",
          desc: "Assess systems thinking, research rigor, and measurable conversion outcomes.",
          tags: ["Systems", "Outcomes", "Research"],
        },
        {
          key: "marketing",
          icon: Megaphone,
          title: "Marketing",
          desc: "Verify channel ROI, CAC discipline, and campaign attribution beyond vanity impressions.",
          tags: ["Channel ROI", "Attribution", "Pipeline"],
        },
        {
          key: "operations",
          icon: Settings2,
          title: "Operations",
          desc: "Score process reliability, cycle-time gains, compliance, and cross-functional delivery.",
          tags: ["Efficiency", "Controls", "Delivery"],
        },
      ];

  const steps = isZh
    ? [
        {
          num: "01",
          title: "选择岗位并导入材料",
          desc: "从 6 大通用岗位模板启动或粘贴真实 JD，支持自动诊断 JD 表达缺陷与批量拖入简历。",
        },
        {
          num: "02",
          title: "逐句核验与防注水评审",
          desc: "系统按岗位定制的 4 维权重并行评估，每条结论强制锚定原文证据并标记夸大表述。",
        },
        {
          num: "03",
          title: "团队校准与协同决策",
          desc: "匿名盲评降低偏见，联动结构化面试记分卡、一键高管简报与候选人沟通草稿完成录用。",
        },
      ]
    : [
        {
          num: "01",
          title: "Pick a role & upload",
          desc: "Launch from 6 role families or paste any JD. Lint unclear requirements and batch-upload resumes.",
        },
        {
          num: "02",
          title: "Evidence-first evaluation",
          desc: "Parallel 4D scoring tailored to the role. Every claim links to verbatim quotes and flags inflation.",
        },
        {
          num: "03",
          title: "Calibrate & hire together",
          desc: "Run blind screening, structured interview scorecards, executive briefs, and candidate outreach.",
        },
      ];

  const renderAuthForm = (
    activeMode: "login" | "register",
    setActiveMode: (m: "login" | "register") => void,
    inModal: boolean
  ) => (
    <div>
      <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-[var(--hp-bg-subtle)] p-1">
        <button
          type="button"
          onClick={() => setActiveMode("register")}
          className={`rounded-lg py-2 text-[13px] font-semibold transition ${
            activeMode === "register"
              ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
              : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
          }`}
        >
          {isZh ? "免费注册" : "Create account"}
        </button>
        <button
          type="button"
          onClick={() => setActiveMode("login")}
          className={`rounded-lg py-2 text-[13px] font-semibold transition ${
            activeMode === "login"
              ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
              : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
          }`}
        >
          {isZh ? "登录账号" : "Sign in"}
        </button>
      </div>

      <p className="mb-5 text-[13px] leading-[1.55] text-[var(--hp-text-secondary)]">
        {activeMode === "register"
          ? isZh
            ? "注册即享免费评估额度，随时可接入自有模型 API 无限扩容。"
            : "Start with free screening quota and connect your own API key anytime."
          : isZh
            ? "输入账号邮箱与密码，进入你的招聘评估工作台。"
            : "Sign in to access your hiring workspaces and scorecards."}
      </p>

      <form onSubmit={(e) => handleSubmit(e, activeMode)} className="space-y-4">
        {activeMode === "register" && (
          <div>
            <label
              htmlFor={inModal ? "modal-auth-name" : "inline-auth-name"}
              className="mb-1.5 block text-[13px] font-medium text-[var(--hp-text-secondary)]"
            >
              {isZh ? "姓名或团队称呼" : "Name or team"}
            </label>
            <input
              id={inModal ? "modal-auth-name" : "inline-auth-name"}
              type="text"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isZh ? "例如：林明 / 招聘团队" : "e.g. Alex / Talent Team"}
              className="h-11 w-full rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3.5 text-[14px] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
            />
          </div>
        )}

        <div>
          <label
            htmlFor={inModal ? "modal-auth-email" : "inline-auth-email"}
            className="mb-1.5 block text-[13px] font-medium text-[var(--hp-text-secondary)]"
          >
            {isZh ? "工作邮箱" : "Work email"}
          </label>
          <input
            id={inModal ? "modal-auth-email" : "inline-auth-email"}
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
            className="h-11 w-full rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3.5 text-[14px] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
          />
        </div>

        <div>
          <label
            htmlFor={inModal ? "modal-auth-password" : "inline-auth-password"}
            className="mb-1.5 block text-[13px] font-medium text-[var(--hp-text-secondary)]"
          >
            {isZh ? "密码" : "Password"}
          </label>
          <input
            id={inModal ? "modal-auth-password" : "inline-auth-password"}
            type="password"
            required
            minLength={activeMode === "register" ? 6 : 1}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="h-11 w-full rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3.5 text-[14px] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
          />
        </div>

        <button
          type="submit"
          disabled={submitting || guestSubmitting}
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--hp-accent)] px-5 text-[14px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          <span>
            {submitting
              ? isZh
                ? "正在提交..."
                : "Submitting..."
              : activeMode === "register"
                ? isZh
                  ? "创建账号并进入工作台"
                  : "Create account & continue"
                : isZh
                  ? "登录工作台"
                  : "Sign in to workspace"}
          </span>
          {!submitting && <ArrowRight className="h-4 w-4" />}
        </button>
      </form>

      <div className="my-5 flex items-center gap-3 text-[13px] text-[var(--hp-text-tertiary)]">
        <div className="h-px flex-1 bg-[var(--hp-border-subtle)]" />
        <span>{isZh ? "或" : "or"}</span>
        <div className="h-px flex-1 bg-[var(--hp-border-subtle)]" />
      </div>

      <button
        type="button"
        disabled={submitting || guestSubmitting}
        onClick={handleGuest}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[14px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
      >
        {guestSubmitting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <ArrowRight className="h-4 w-4" />
        )}
        <span>{isZh ? "免登录体验游客沙盒" : "Try Guest Sandbox"}</span>
      </button>
    </div>
  );

  return (
    <div className="min-h-screen overflow-x-clip bg-[var(--hp-bg-canvas)] text-[var(--hp-text-primary)]">
      {/* Sticky Glass Marketing Navbar */}
      <header className="sticky top-0 z-40 border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-4 px-5 sm:px-8">
          <a href="#top" className="flex shrink-0 items-center gap-2.5">
            <BrandLogo className="h-7 w-7" />
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--hp-text-primary)]">
              HirePilot
            </span>
          </a>

          <nav className="hidden items-center gap-7 md:flex">
            <a
              href="#features"
              className="text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:text-[var(--hp-text-primary)]"
            >
              {isZh ? "核心能力" : "Features"}
            </a>
            <a
              href="#roles"
              className="text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:text-[var(--hp-text-primary)]"
            >
              {isZh ? "适用岗位" : "Roles"}
            </a>
            <a
              href="#workflow"
              className="text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:text-[var(--hp-text-primary)]"
            >
              {isZh ? "工作流程" : "Workflow"}
            </a>
            <a
              href="#register"
              className="text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:text-[var(--hp-text-primary)]"
            >
              {isZh ? "注册体验" : "Get Started"}
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleLocale}
              aria-label={t.switchLangTitle}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
            >
              <Languages className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
              <span className="hidden sm:inline">{t.switchLangBtn}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => openModal("login")}
              className="hidden h-9 items-center rounded-full px-3.5 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] sm:inline-flex"
            >
              {isZh ? "登录" : "Sign in"}
            </button>

            <button
              type="button"
              onClick={() => openModal("register")}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--hp-accent)] px-4 text-[13px] font-semibold text-white transition hover:opacity-90"
            >
              <span>{isZh ? "免费注册" : "Sign up free"}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section id="top" className="relative overflow-hidden pb-16 pt-14 sm:pb-24 sm:pt-20">
        {/* Subtle Apple-style ambient radial light */}
        <div
          aria-hidden="true"
          className="hp-animate-ambient pointer-events-none absolute left-1/2 top-[-120px] h-[520px] w-[960px] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(0,113,227,0.12),transparent_68%)] dark:bg-[radial-gradient(ellipse_at_center,rgba(41,151,255,0.16),transparent_68%)]"
        />

        <div className="relative mx-auto max-w-[1160px] px-5 sm:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <div className="hp-animate-fade-up inline-flex items-center gap-2 rounded-full border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--hp-text-secondary)] shadow-card-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--hp-accent)]" />
              <span>
                {isZh
                  ? "面向全岗位团队的循证招聘工作台"
                  : "Evidence-first AI recruiting for every role"}
              </span>
            </div>

            <h1 className="hp-animate-fade-up mt-6 text-[36px] font-semibold leading-[1.12] tracking-[-0.03em] text-[var(--hp-text-primary)] sm:text-[48px]">
              {isZh ? (
                <>
                  每一份招聘判断，
                  <br className="hidden sm:block" />
                  都有原文证据可循。
                </>
              ) : (
                <>
                  Every hiring decision,
                  <br className="hidden sm:block" />
                  backed by verbatim proof.
                </>
              )}
            </h1>

            <p className="hp-animate-fade-up mx-auto mt-5 max-w-2xl text-[18px] font-normal leading-[1.55] text-[var(--hp-text-secondary)]">
              {isZh
                ? "不止适用于研发岗。为产品、销售、设计、市场、运营与技术团队提供结构化评估、防注水核验、匿名盲评与协作面试流。"
                : "Built beyond engineering. Structured screening, anti-inflation checks, blind review, and team calibration across product, sales, design, marketing, and operations."}
            </p>

            <div className="hp-animate-fade-up mt-8 flex flex-wrap items-center justify-center gap-3">
              <a
                href="#register"
                className="inline-flex h-12 items-center gap-2 rounded-full bg-[var(--hp-accent)] px-7 text-[14px] font-semibold text-white shadow-card-sm transition hover:opacity-90"
              >
                <span>{isZh ? "免费注册开始使用" : "Get started free"}</span>
                <ArrowRight className="h-4 w-4" />
              </a>
              <button
                type="button"
                disabled={guestSubmitting}
                onClick={handleGuest}
                className="inline-flex h-12 items-center gap-2 rounded-full border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-6 text-[14px] font-medium text-[var(--hp-text-primary)] shadow-card-sm transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
              >
                {guestSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{isZh ? "免登录体验游客沙盒" : "Try Guest Sandbox"}</span>
              </button>
            </div>

            <div className="hp-animate-fade-up mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[13px] text-[var(--hp-text-tertiary)]">
              <span className="inline-flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-[var(--hp-success-fg)]" />
                <span>{isZh ? "内置免费体验额度" : "Free starter quota"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-[var(--hp-success-fg)]" />
                <span>{isZh ? "支持接入自有 API Key" : "Bring your own API key"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-[var(--hp-success-fg)]" />
                <span>{isZh ? "团队工作组隔离协作" : "Workspace RBAC isolation"}</span>
              </span>
            </div>
          </div>

          {/* Interactive macOS-style Live Demo Window */}
          <div className="hp-animate-fade-up mx-auto mt-14 max-w-[960px]">
            <div className="overflow-hidden rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-popover">
              {/* Window chrome */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)]/70 px-5 py-3">
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-[var(--hp-border-strong)]" />
                  <span className="h-3 w-3 rounded-full bg-[var(--hp-border-strong)]" />
                  <span className="h-3 w-3 rounded-full bg-[var(--hp-border-strong)]" />
                  <span className="ml-2 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                    {isZh ? "实时评估演示窗" : "Interactive Evaluation Preview"}
                  </span>
                </div>

                {/* Role Switcher */}
                <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-[var(--hp-bg-subtle)] p-1">
                  {(["product", "sales", "engineering"] as DemoRole[]).map((role) => (
                    <button
                      key={role}
                      type="button"
                      onClick={() => setDemoRole(role)}
                      className={`rounded-full px-3 py-1 text-[13px] font-medium transition ${
                        demoRole === role
                          ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                          : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                      }`}
                    >
                      {DEMO_CONTENT[locale][role].verified.roleLabel}
                    </button>
                  ))}
                </div>
              </div>

              {/* Demo Body */}
              <div className="grid gap-6 p-6 sm:p-8 lg:grid-cols-12 lg:items-start">
                {/* Left: Candidate header + 4D bars */}
                <div className="space-y-5 lg:col-span-7">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--hp-text-primary)]">
                          {activeDemo.candidateName}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[13px] font-semibold ${
                            isVerified
                              ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                              : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                          }`}
                        >
                          {activeDemo.tier}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                        {activeDemo.candidateRole}
                      </p>
                    </div>

                    <div className="text-right">
                      <div className="text-[28px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-[var(--hp-text-primary)]">
                        {activeDemo.score}
                      </div>
                      <div
                        className={`mt-1.5 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-medium ${
                          isVerified
                            ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                            : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isVerified ? "bg-[var(--hp-success-fg)]" : "bg-[var(--hp-danger-fg)]"
                          }`}
                        />
                        <span>{activeDemo.tag}</span>
                      </div>
                    </div>
                  </div>

                  {/* 4 Role-Native Bars */}
                  <div
                    key={`${demoRole}-${demoOutcome}`}
                    className="space-y-3.5 border-t border-[var(--hp-border-subtle)] pt-5"
                  >
                    {activeDemo.dims.map((dim) => (
                      <div key={dim.label} className="space-y-1.5">
                        <div className="flex items-center justify-between text-[13px]">
                          <span className="font-medium text-[var(--hp-text-secondary)]">
                            {dim.label}
                          </span>
                          <span className="font-semibold tabular-nums text-[var(--hp-text-primary)]">
                            {dim.value}
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-[var(--hp-bg-subtle)]">
                          <div
                            className={`hp-bar-fill h-full rounded-full ${
                              isVerified ? "bg-[var(--hp-accent)]" : "bg-[var(--hp-danger-fg)]"
                            }`}
                            style={{ width: `${dim.pct}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Right: Evidence Quote + Outcome Toggle */}
                <div className="flex flex-col justify-between space-y-4 lg:col-span-5">
                  <div className="inline-flex w-full rounded-xl bg-[var(--hp-bg-subtle)] p-1">
                    <button
                      type="button"
                      onClick={() => setDemoOutcome("verified")}
                      className={`flex-1 rounded-lg py-1.5 text-[13px] font-medium transition ${
                        isVerified
                          ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                          : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                      }`}
                    >
                      {isZh ? "高匹配样本" : "Strong Match"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDemoOutcome("flagged")}
                      className={`flex-1 rounded-lg py-1.5 text-[13px] font-medium transition ${
                        !isVerified
                          ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)] shadow-sm"
                          : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                      }`}
                    >
                      {isZh ? "风险拦截" : "Risk Flagged"}
                    </button>
                  </div>

                  <div
                    className={`rounded-2xl border-l-2 bg-[var(--hp-bg-canvas)] p-4 ${
                      isVerified
                        ? "border-l-[var(--hp-accent)]"
                        : "border-l-[var(--hp-danger-fg)]"
                    }`}
                  >
                    <p className="text-[14px] leading-[1.65] text-[var(--hp-text-primary)]">
                      “{activeDemo.quote}”
                    </p>
                    <div
                      className={`mt-2.5 flex items-center gap-1.5 text-[13px] font-medium ${
                        isVerified ? "text-[var(--hp-success-fg)]" : "text-[var(--hp-danger-fg)]"
                      }`}
                    >
                      {isVerified ? (
                        <FileCheck2 className="h-4 w-4 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                      )}
                      <span>{activeDemo.source}</span>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4">
                    <div className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                      {isZh ? "建议面试追问" : "Suggested Follow-up"}
                    </div>
                    <p className="mt-1.5 text-[13px] leading-[1.6] text-[var(--hp-text-secondary)]">
                      {activeDemo.followUp}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Universal 6-Role Matrix */}
      <section id="roles" className="border-t border-[var(--hp-border-subtle)] py-20 sm:py-24">
        <div className="mx-auto max-w-[1160px] px-5 sm:px-8">
          <div className="hp-reveal mx-auto max-w-2xl text-center">
            <h2 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
              {isZh ? "一套标准引擎，覆盖六大核心岗位族" : "One engine, tailored for six core role families"}
            </h2>
            <p className="mt-3 text-[14px] leading-[1.65] text-[var(--hp-text-secondary)]">
              {isZh
                ? "根据不同岗位自动切换评价维度、证据要求与防注水规则，让业务负责人与 HR 都在同一语言下做决策。"
                : "Evaluation weights, evidence prompts, and integrity checks automatically adapt to each function."}
            </p>
          </div>

          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {roleCards.map((role, idx) => {
              const Icon = role.icon;
              return (
                <div
                  key={role.key}
                  style={{ transitionDelay: `${idx * 50}ms` }}
                  className="hp-reveal group rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 shadow-card-sm transition duration-300 hover:-translate-y-0.5 hover:border-[var(--hp-border-strong)]"
                >
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]">
                    <Icon className="h-5 w-5" />
                  </div>
                  <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.015em] text-[var(--hp-text-primary)]">
                    {role.title}
                  </h3>
                  <p className="mt-2 text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
                    {role.desc}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {role.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-[var(--hp-bg-subtle)] px-2.5 py-1 text-[13px] font-medium text-[var(--hp-text-secondary)]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Apple Bento Feature Showcase */}
      <section
        id="features"
        className="border-t border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/50 py-20 sm:py-24"
      >
        <div className="mx-auto max-w-[1160px] px-5 sm:px-8">
          <div className="hp-reveal mx-auto max-w-2xl text-center">
            <h2 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
              {isZh ? "为严谨招聘流程打造的每一处细节" : "Designed for rigorous hiring decisions"}
            </h2>
            <p className="mt-3 text-[14px] leading-[1.65] text-[var(--hp-text-secondary)]">
              {isZh
                ? "把不可解释的黑盒打分，变成可溯源、可校准、可复盘的团队标准资产。"
                : "Replace opaque AI rankings with traceable evidence, team calibration, and enterprise controls."}
            </p>
          </div>

          <div className="mt-12 grid gap-5 lg:grid-cols-12">
            {/* Wide Bento Card: Verbatim Grounding */}
            <div className="hp-reveal rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-7 shadow-card-sm lg:col-span-7">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.015em] text-[var(--hp-text-primary)]">
                {isZh ? "原文逐字锚定与防注水校验" : "Verbatim grounding & anti-inflation checks"}
              </h3>
              <p className="mt-2 max-w-xl text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "每一条亮点与风险都必须回溯到简历原文句子，自动拦截模糊宏大叙事与疑似包装经历。"
                  : "Every strength and risk cites the exact resume passage, flagging vague claims and inflated ownership."}
              </p>

              <div className="mt-6 grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-4">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--hp-success-fg)]">
                    <Check className="h-4 w-4" />
                    <span>{isZh ? "证据锚定" : "Grounded claim"}</span>
                  </div>
                  <p className="mt-2 text-[13px] leading-[1.55] text-[var(--hp-text-secondary)]">
                    {isZh
                      ? "“续费率提升 14.2%，交付周期从 18 天压至 6 天” — 与原文逐字匹配。"
                      : "“NRR +14.2%, onboarding cut from 18 to 6 days” — matched verbatim."}
                  </p>
                </div>
                <div className="rounded-2xl border border-[var(--hp-danger-fg)]/20 bg-[var(--hp-danger-bg)]/60 p-4">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--hp-danger-fg)]">
                    <AlertTriangle className="h-4 w-4" />
                    <span>{isZh ? "自动标记风险" : "Auto-flagged risk"}</span>
                  </div>
                  <p className="mt-2 text-[13px] leading-[1.55] text-[var(--hp-text-secondary)]">
                    {isZh
                      ? "“推动公司千万级增长” — 缺少基线指标与个人贡献边界说明。"
                      : "“Drove multi-million growth” — missing baseline and personal attribution."}
                  </p>
                </div>
              </div>
            </div>

            {/* Interactive Bento Card: Blind Screening Mode */}
            <div className="hp-reveal flex flex-col justify-between rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-7 shadow-card-sm lg:col-span-5">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--hp-bg-subtle)] text-[var(--hp-text-primary)]">
                    {blindEnabled ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                  </div>
                  <button
                    type="button"
                    onClick={() => setBlindEnabled((prev) => !prev)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition ${
                      blindEnabled
                        ? "bg-[var(--hp-accent)] text-white"
                        : "border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)]"
                    }`}
                  >
                    <span>
                      {blindEnabled
                        ? isZh
                          ? "匿名盲评已开启"
                          : "Blind Mode On"
                        : isZh
                          ? "点击开启匿名盲评"
                          : "Enable Blind Mode"}
                    </span>
                  </button>
                </div>

                <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.015em] text-[var(--hp-text-primary)]">
                  {isZh ? "一键匿名盲评，减少主观偏见" : "One-click blind screening"}
                </h3>
                <p className="mt-2 text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
                  {isZh
                    ? "初筛阶段自动脱敏姓名、联系方式与学校信息，先看能力证据再决定是否揭盲。"
                    : "Redact names, contact details, and identifiers during screening before revealing."}
                </p>
              </div>

              <div className="mt-6 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-4 transition-all">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-[var(--hp-text-primary)]">
                      {blindEnabled ? "Candidate #01" : isZh ? "林明" : "Ming Lin"}
                    </div>
                    <div className="mt-0.5 truncate text-[13px] text-[var(--hp-text-tertiary)]">
                      {blindEnabled
                        ? isZh
                          ? "联系方式与院校已脱敏保护"
                          : "Contact & school info redacted"
                        : "linming@example.com · 138****9021"}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-full bg-[var(--hp-success-bg)] px-2.5 py-0.5 text-[13px] font-semibold tabular-nums text-[var(--hp-success-fg)]">
                    91.5
                  </span>
                </div>
              </div>
            </div>

            {/* 3 Bottom Bento Cards */}
            <div className="hp-reveal rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-7 shadow-card-sm lg:col-span-4">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--hp-bg-subtle)] text-[var(--hp-text-primary)]">
                <Briefcase className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.015em] text-[var(--hp-text-primary)]">
                {isZh ? "结构化记分卡与校准记忆" : "Scorecards & calibration memory"}
              </h3>
              <p className="mt-2 text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "面试官可在线提交多维评价，团队人工改分理由自动沉淀为可复用的评估准则。"
                  : "Capture structured interview feedback and turn overrides into reusable team rubric rules."}
              </p>
            </div>

            <div className="hp-reveal rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-7 shadow-card-sm lg:col-span-4">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--hp-bg-subtle)] text-[var(--hp-text-primary)]">
                <Mail className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.015em] text-[var(--hp-text-primary)]">
                {isZh ? "候选人沟通与高管简报" : "Candidate comms & exec briefs"}
              </h3>
              <p className="mt-2 text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "一键生成邀约、推进或婉拒沟通草稿，并自动输出可直接发给管理层的招聘进展简报。"
                  : "Draft outreach, rejection, or offer notes and generate executive hiring summaries in seconds."}
              </p>
            </div>

            <div className="hp-reveal rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-7 shadow-card-sm lg:col-span-4">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--hp-bg-subtle)] text-[var(--hp-text-primary)]">
                <BarChart3 className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.015em] text-[var(--hp-text-primary)]">
                {isZh ? "Webhook、审计与评测实验室" : "Webhooks, audit & eval lab"}
              </h3>
              <p className="mt-2 text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "原生接入飞书、钉钉、企微与 Slack，配套不可篡改操作审计与模型 A/B 评测对比。"
                  : "Connect Slack, Feishu, DingTalk, or WeCom with immutable audit logs and A/B eval arenas."}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 3-Step Workflow */}
      <section id="workflow" className="border-t border-[var(--hp-border-subtle)] py-20 sm:py-24">
        <div className="mx-auto max-w-[1160px] px-5 sm:px-8">
          <div className="hp-reveal mx-auto max-w-2xl text-center">
            <h2 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
              {isZh ? "三步跑通高效团队初筛" : "Three steps to structured hiring"}
            </h2>
          </div>

          <div className="mt-14 grid gap-8 md:grid-cols-3 md:gap-6">
            {steps.map((step, idx) => (
              <div key={step.num} style={{ transitionDelay: `${idx * 60}ms` }} className="hp-reveal relative">
                {idx < steps.length - 1 && (
                  <div
                    aria-hidden="true"
                    className="hidden md:block absolute left-14 right-[-12px] top-6 h-px bg-[var(--hp-border-subtle)]"
                  />
                )}
                <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[14px] font-semibold tabular-nums text-[var(--hp-accent)] shadow-card-sm">
                  {step.num}
                </div>
                <h3 className="mt-5 text-[18px] font-semibold tracking-[-0.015em] text-[var(--hp-text-primary)]">
                  {step.title}
                </h3>
                <p className="mt-2 text-[14px] leading-[1.65] text-[var(--hp-text-secondary)]">
                  {step.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Embedded Conversion & Registration Section */}
      <section
        id="register"
        className="border-t border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/50 py-20 sm:py-24"
      >
        <div className="mx-auto grid max-w-[1080px] items-center gap-12 px-5 sm:px-8 lg:grid-cols-12">
          <div className="hp-reveal space-y-6 lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full bg-[var(--hp-accent-soft)] px-3 py-1 text-[13px] font-semibold text-[var(--hp-accent)]">
              <Layers className="h-3.5 w-3.5" />
              <span>{isZh ? "开箱即用 · 支持自有密钥" : "Ready in minutes · BYOK friendly"}</span>
            </div>
            <h2 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
              {isZh ? "立即创建你的团队评估工作台" : "Start your team workspace today"}
            </h2>
            <p className="text-[14px] leading-[1.65] text-[var(--hp-text-secondary)]">
              {isZh
                ? "无需绑定银行卡，注册即获免费评估额度与最多 3 个团队工作组。接入个人或企业 API Key 后可立即解锁无限评估与 20 个工作组容量。"
                : "No credit card required. Register for free starter quota and up to 3 workspaces, or connect your own API key for unlimited runs and 20 workspaces."}
            </p>

            <ul className="space-y-3 text-[14px] text-[var(--hp-text-secondary)]">
              {(isZh
                ? [
                    "内置 6 大通用岗位评估模板与 JD 质量检查器",
                    "个人空间与团队工作组数据严格隔离",
                    "支持随时导出 CSV 排行榜、高管简报与审计记录",
                  ]
                : [
                    "6 ready-to-use role templates with built-in JD linting",
                    "Strict workspace data isolation with role permissions",
                    "Export CSV rankings, executive briefs, and audit logs",
                  ]
              ).map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hp-success-fg)]" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="hp-reveal lg:col-span-6">
            <div className="rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 shadow-popover sm:p-8">
              {renderAuthForm(inlineMode, setInlineMode, false)}
            </div>
          </div>
        </div>
      </section>

      {/* Minimal Footer */}
      <footer className="border-t border-[var(--hp-border-subtle)] py-10">
        <div className="mx-auto flex max-w-[1160px] flex-col items-center justify-between gap-4 px-5 sm:flex-row sm:px-8">
          <div className="flex items-center gap-2.5">
            <BrandLogo className="h-6 w-6" />
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--hp-text-primary)]">
              HirePilot
            </span>
            <span className="text-[13px] text-[var(--hp-text-tertiary)]">
              © 2026 HirePilot
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-[13px] text-[var(--hp-text-secondary)]">
            <a href="#features" className="transition hover:text-[var(--hp-text-primary)]">
              {isZh ? "核心能力" : "Features"}
            </a>
            <a href="#roles" className="transition hover:text-[var(--hp-text-primary)]">
              {isZh ? "适用岗位" : "Roles"}
            </a>
            <a href="#workflow" className="transition hover:text-[var(--hp-text-primary)]">
              {isZh ? "工作流程" : "Workflow"}
            </a>
            <button
              type="button"
              onClick={() => openModal("register")}
              className="font-medium text-[var(--hp-accent)] transition hover:opacity-80"
            >
              {isZh ? "免费注册" : "Sign up"}
            </button>
          </div>
        </div>
      </footer>

      {/* Centered Auth Modal triggered from top navbar */}
      {authModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setAuthModalOpen(false);
          }}
        >
          <div className="relative w-full max-w-md rounded-3xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 shadow-popover sm:p-7">
            <div className="mb-5 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <BrandLogo className="h-6 w-6" />
                <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--hp-text-primary)]">
                  HirePilot
                </span>
              </div>
              <button
                type="button"
                aria-label={isZh ? "关闭弹窗" : "Close modal"}
                onClick={() => setAuthModalOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--hp-text-secondary)] transition hover:bg-[var(--hp-bg-subtle)] hover:text-[var(--hp-text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderAuthForm(modalMode, setModalMode, true)}
          </div>
        </div>
      )}
    </div>
  );
}
