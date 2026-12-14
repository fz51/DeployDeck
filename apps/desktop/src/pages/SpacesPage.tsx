import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Container,
  Copy,
  Edit3,
  FolderOpen,
  GitBranch,
  Globe,
  HeartPulse,
  History,
  Layers,
  Package,
  Play,
  Plus,
  Rocket,
  Save,
  Search,
  Server as ServerIcon,
  Settings2,
  Shield,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { api, copyToClipboard, pickDirectory, pickFile } from "../lib/api";
import type { ConfirmDialogOptions } from "../components/ConfirmDialog";
import { ConfirmProdModal } from "../components/ConfirmProdModal";
import { AssetsPage } from "./AssetsPage";
import { DeployPage } from "./DeployPage";
import type {
  Environment,
  HistoryEntry,
  Server,
  Service,
  TaskSummary,
  Workflow,
  WorkflowStep,
  Workspace,
} from "../lib/types";

interface Props {
  workspaces: Workspace[];
  activeWsId: string;
  activeWorkspace: Workspace | null;
  environments: Environment[];
  activeEnvId: string;
  activeEnvironment: Environment | null;
  services: Service[];
  servers: Server[];
  workflows: Workflow[];
  tasks: TaskSummary[];
  history: HistoryEntry[];
  enteredWorkspace: boolean;
  onEnterWorkspace: (wsId: string) => void;
  onExitWorkspace: () => void;
  onSelectEnv: (envId: string) => void;
  onRefreshAll: () => Promise<void>;
  onOpenTask: (taskId: string) => void;
  onGoRemote: () => void;
  onConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  onToast: (msg: string, type?: "ok" | "err") => void;
}

type SpaceInnerTab = "pipelines" | "services" | "environments" | "assets" | "history";

interface SpaceTemplateCard {
  id: string;
  title: string;
  tag: string;
  accent: string;
  defaultName: string;
  defaultRepo: string;
  summary: string;
  stepsPreview: string[];
  icon: React.ComponentType<any>;
}

const SPACE_TEMPLATES: SpaceTemplateCard[] = [
  {
    id: "blank",
    title: "空白自定义空间",
    tag: "通用自由编排",
    accent: "from-sky-500/20 to-cyan-500/10 border-sky-500/30 text-sky-400",
    defaultName: "我的发布空间",
    defaultRepo: "",
    summary: "从零自由组合任意本地构建、打包、SFTP 推送、远端命令与探活步骤，不绑定任何框架。",
    stepsPreview: ["本地命令", "自由添加步骤"],
    icon: Sparkles,
  },
  {
    id: "frontend-static",
    title: "前端静态站点案例",
    tag: "Vite / React / Vue",
    accent: "from-emerald-500/20 to-teal-500/10 border-emerald-500/30 text-emerald-400",
    defaultName: "Web 前端站点",
    defaultRepo: "",
    summary: "本地编译前端 → 归档打包 → SFTP 上传 → 远端原子切软链并重载 Nginx → 访问探活。",
    stepsPreview: ["pnpm build", "打包 dist", "SFTP 上传", "切软链重载", "HTTP 探活"],
    icon: Globe,
  },
  {
    id: "java-spring",
    title: "Java / Spring Boot 案例",
    tag: "Maven / Gradle JAR",
    accent: "from-amber-500/20 to-orange-500/10 border-amber-500/30 text-amber-400",
    defaultName: "Java 后端服务",
    defaultRepo: "",
    summary: "Maven 编译 JAR → SFTP 推送版本包 → 切换 current.jar 并重启 systemd → Actuator 探活。",
    stepsPreview: ["mvn package", "上传 JAR", "重启服务", "健康探活"],
    icon: Terminal,
  },
  {
    id: "docker-compose",
    title: "Docker Compose 案例",
    tag: "容器滚动更新",
    accent: "from-indigo-500/20 to-violet-500/10 border-indigo-500/30 text-indigo-400",
    defaultName: "容器编排服务",
    defaultRepo: "",
    summary: "上传 docker-compose.yml → 远端拉取新镜像并平滑重建容器 → 自动清理旧镜像并探活。",
    stepsPreview: ["上传 Compose", "pull & up -d", "健康检查"],
    icon: Container,
  },
  {
    id: "prokeeper",
    title: "ProKeeper Platform 实战案例",
    tag: "多服务参考案例",
    accent: "from-fuchsia-500/20 to-pink-500/10 border-fuchsia-500/30 text-fuchsia-400",
    defaultName: "ProKeeper Platform",
    defaultRepo: "/Users/fangzhi/Dev/prokeeper/prokeeper-platform",
    summary: "内置完整多模块参考案例：含 12 个前后端微应用/微服务清单、测试/生产环境与步骤流程。",
    stepsPreview: ["12 服务清单", "测试/生产隔离", "全量步骤流"],
    icon: Boxes,
  },
];

interface StepMeta {
  value: string;
  label: string;
  shortLabel: string;
  badgeClass: string;
  icon: React.ComponentType<any>;
  hint: string;
}

const STEP_CATALOG: StepMeta[] = [
  {
    value: "local_shell",
    label: "本地 Shell 命令 / 构建",
    shortLabel: "本地命令",
    badgeClass: "border-sky-500/40 bg-sky-500/15 text-sky-300",
    icon: Terminal,
    hint: "在本机执行任意编译、测试、打包或脚本命令（自动注入登录 Shell PATH）",
  },
  {
    value: "archive_package",
    label: "归档打包 (.tar.gz + SHA256)",
    shortLabel: "打包归档",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    icon: Package,
    hint: "将本地目录或产物文件压缩为标准 .tar.gz 包，下游可通过 {{steps.<id>.archive_path}} 引用",
  },
  {
    value: "sftp_upload",
    label: "SFTP 上传文件到服务器",
    shortLabel: "SFTP 上传",
    badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    icon: Upload,
    hint: "通过加密 SFTP 通道将本地文件/压缩包上传至当前环境目标主机",
  },
  {
    value: "ssh_exec",
    label: "远端 SSH 执行脚本",
    shortLabel: "远端脚本",
    badgeClass: "border-violet-500/40 bg-violet-500/15 text-violet-300",
    icon: Code2,
    hint: "在目标主机上执行解压、切软链、重启服务、Docker Compose 或数据库迁移脚本",
  },
  {
    value: "http_health_check",
    label: "HTTP 接口健康探活",
    shortLabel: "HTTP 探活",
    badgeClass: "border-teal-500/40 bg-teal-500/15 text-teal-300",
    icon: HeartPulse,
    hint: "带重试间隔地校验服务 HTTP 状态码，确认发布真正就绪",
  },
  {
    value: "sleep",
    label: "等待延迟 (Sleep)",
    shortLabel: "等待延迟",
    badgeClass: "border-slate-500/40 bg-slate-500/15 text-slate-300",
    icon: Clock,
    hint: "在步骤之间暂停指定秒数，给进程预热或网关收敛留出缓冲",
  },
  {
    value: "native_host_deploy",
    label: "宿主机多服务发布引擎",
    shortLabel: "多服务发布",
    badgeClass: "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300",
    icon: Rocket,
    hint: "调用空间内定义的「服务清单」，批量构建、原子发布与刷新 Nginx（适合多模块项目）",
  },
];

const ENV_COLOR_PRESETS = [
  { label: "开发", code: "dev", type: "dev", color: "#38bdf8" },
  { label: "测试", code: "test", type: "test", color: "#10b981" },
  { label: "预发", code: "staging", type: "staging", color: "#f59e0b" },
  { label: "生产", code: "prod", type: "prod", color: "#ef4444" },
  { label: "客户现场", code: "site", type: "site", color: "#a855f7" },
];

function getStepMeta(stepType: string): StepMeta {
  return (
    STEP_CATALOG.find((s) => s.value === stepType) || {
      value: stepType,
      label: stepType,
      shortLabel: stepType,
      badgeClass: "border-slate-600 bg-slate-800 text-slate-300",
      icon: Settings2,
      hint: "",
    }
  );
}

function makeDefaultStep(stepType: string, index: number, existingSteps: WorkflowStep[]): WorkflowStep {
  const baseId = `step-${index + 1}`;
  let id = baseId;
  let suffix = 2;
  while (existingSteps.some((s) => s.id === id)) {
    id = `${baseId}-${suffix++}`;
  }
  const prevArchive = [...existingSteps].reverse().find((s) => s.type === "archive_package");
  const defaultCfg: Record<string, any> =
    stepType === "local_shell"
      ? { cwd: "{{workspace.repo_root}}", command: "echo 'Running build step...'" }
      : stepType === "archive_package"
      ? { source_path: "{{workspace.repo_root}}/dist", package_name: "release-{{vars.version}}" }
      : stepType === "sftp_upload"
      ? {
          local_path: prevArchive
            ? `{{steps.${prevArchive.id}.archive_path}}`
            : "{{workspace.repo_root}}/dist/app.tar.gz",
          remote_path: "{{env.deploy_root}}/packages/release-{{vars.version}}.tar.gz",
        }
      : stepType === "ssh_exec"
      ? {
          use_sudo: false,
          script: "set -e\necho \"Deploying {{vars.version}} on $(hostname)\"",
        }
      : stepType === "native_host_deploy"
      ? { service_ids: [], skip_build: false, sync_config: true, update_nginx: true }
      : stepType === "http_health_check"
      ? {
          url: "http://{{server.host}}:{{env.gateway_port}}/",
          expect_status: 200,
          retries: 5,
          interval_sec: 3,
        }
      : { seconds: 3 };

  const meta = getStepMeta(stepType);
  return {
    id,
    name: meta.label,
    type: stepType,
    enabled: true,
    timeout_sec: 300,
    continue_on_error: false,
    on_failure_cmd: null,
    config: defaultCfg,
  };
}

export const SpacesPage: React.FC<Props> = ({
  workspaces,
  activeWsId,
  activeWorkspace,
  environments,
  activeEnvId,
  activeEnvironment,
  services,
  servers,
  workflows,
  tasks,
  history,
  enteredWorkspace,
  onEnterWorkspace,
  onExitWorkspace,
  onSelectEnv,
  onRefreshAll,
  onOpenTask,
  onGoRemote,
  onConfirm,
  onToast,
}) => {
  // ---------------- Plaza state ----------------
  const [spaceQuery, setSpaceQuery] = useState("");
  const [wsModal, setWsModal] = useState(false);
  const [wsEdit, setWsEdit] = useState<Partial<Workspace>>({});
  const [wsIsEdit, setWsIsEdit] = useState(false);

  const [templateModal, setTemplateModal] = useState<SpaceTemplateCard | null>(null);
  const [tplName, setTplName] = useState("");
  const [tplRepo, setTplRepo] = useState("");
  const [creatingTpl, setCreatingTpl] = useState(false);

  // ---------------- Inside-workspace state ----------------
  const [innerTab, setInnerTab] = useState<SpaceInnerTab>("pipelines");

  const boundServers = useMemo(() => {
    if (!activeEnvironment || activeEnvironment.server_ids.length === 0) return servers;
    return servers.filter((s) => activeEnvironment.server_ids.includes(s.id));
  }, [activeEnvironment, servers]);

  const [selectedServerId, setSelectedServerId] = useState<string>("");

  useEffect(() => {
    if (boundServers.length > 0 && !boundServers.some((s) => s.id === selectedServerId)) {
      setSelectedServerId(boundServers[0].id);
    } else if (boundServers.length === 0) {
      setSelectedServerId("");
    }
  }, [boundServers, selectedServerId]);

  // Pipeline editor state
  const [wfTemplates, setWfTemplates] = useState<Workflow[]>([]);
  const [editingWf, setEditingWf] = useState<Workflow | null>(null);
  const [dirtyWf, setDirtyWf] = useState(false);
  const [wfMode, setWfMode] = useState<"visual" | "yaml">("visual");
  const [yamlText, setYamlText] = useState("");
  const [wfRunVersion, setWfRunVersion] = useState("");
  const [showRuntimeVars, setShowRuntimeVars] = useState(false);
  const [runtimeVarsText, setRuntimeVarsText] = useState("");
  const [expandedAdvSteps, setExpandedAdvSteps] = useState<Record<string, boolean>>({});
  const [showTplDropdown, setShowTplDropdown] = useState(false);

  // Production confirmation modal
  const [prodConfirm, setProdConfirm] = useState<{
    open: boolean;
    actionLabel: string;
    summary: string;
    onConfirm: () => void;
  }>({ open: false, actionLabel: "", summary: "", onConfirm: () => {} });

  // Environment CRUD modal
  const [envModal, setEnvModal] = useState(false);
  const [envEdit, setEnvEdit] = useState<Partial<Environment>>({});
  const [envIsEdit, setEnvIsEdit] = useState(false);
  const [envVarsText, setEnvVarsText] = useState("");

  // Service CRUD modal (inside 服务清单 tab)
  const [svcModal, setSvcModal] = useState(false);
  const [svcEdit, setSvcEdit] = useState<Partial<Service>>({});
  const [svcIsEdit, setSvcIsEdit] = useState(false);

  useEffect(() => {
    api
      .listWorkflowTemplates()
      .then((res) => setWfTemplates(res.templates || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!activeWorkspace) {
      setEditingWf(null);
      setDirtyWf(false);
      return;
    }
    if (workflows.length > 0) {
      setEditingWf((prev) => {
        if (prev && prev.workspace_id === activeWorkspace.id && workflows.some((w) => w.id === prev.id)) {
          return dirtyWf ? prev : workflows.find((w) => w.id === prev.id) || workflows[0];
        }
        return workflows[0];
      });
      setDirtyWf(false);
      setWfMode("visual");
    } else {
      setEditingWf(null);
      setDirtyWf(false);
      setWfMode("visual");
    }
  }, [activeWorkspace?.id, workflows]);

  // Escape closes open modals
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (templateModal) setTemplateModal(null);
        else if (wsModal) setWsModal(false);
        else if (envModal) setEnvModal(false);
        else if (svcModal) setSvcModal(false);
        else if (showTplDropdown) setShowTplDropdown(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [templateModal, wsModal, envModal, svcModal, showTplDropdown]);

  // ---------------- Handlers: Workspaces ----------------
  const filteredSpaces = useMemo(() => {
    const q = spaceQuery.trim().toLowerCase();
    if (!q) return workspaces;
    return workspaces.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        (w.description || "").toLowerCase().includes(q) ||
        (w.repo_root || "").toLowerCase().includes(q)
    );
  }, [workspaces, spaceQuery]);

  const openCreateFromTemplate = (tpl: SpaceTemplateCard) => {
    setTemplateModal(tpl);
    setTplName(tpl.defaultName);
    setTplRepo(tpl.defaultRepo);
  };

  const handleConfirmTemplateCreate = async () => {
    if (!templateModal) return;
    if (!tplName.trim()) {
      onToast("请填写发布空间名称", "err");
      return;
    }
    setCreatingTpl(true);
    try {
      const res = await api.createWorkspaceFromTemplate(
        templateModal.id,
        tplName.trim(),
        tplRepo.trim()
      );
      setTemplateModal(null);
      await onRefreshAll();
      onEnterWorkspace(res.workspace.id);
      setInnerTab("pipelines");
      onToast(`发布空间「${res.workspace.name}」已就绪`);
    } catch (e: any) {
      onToast(e.message || "创建失败", "err");
    } finally {
      setCreatingTpl(false);
    }
  };

  const saveWorkspace = async () => {
    if (!wsEdit.name?.trim()) {
      onToast("空间名称不能为空", "err");
      return;
    }
    try {
      const res =
        wsIsEdit && wsEdit.id
          ? await api.updateWorkspace(wsEdit.id, wsEdit)
          : await api.createWorkspace(wsEdit);
      setWsModal(false);
      await onRefreshAll();
      if (!wsIsEdit) {
        onEnterWorkspace(res.workspace.id);
        setInnerTab("pipelines");
      }
      onToast(wsIsEdit ? "空间信息已更新" : "发布空间已创建");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const handleDeleteWorkspace = async (ws: Workspace) => {
    const ok = await onConfirm({
      title: "删除发布空间",
      message: `确认删除空间「${ws.name}」及其所有隔离环境、自定义步骤流程与服务清单？此操作不可恢复。`,
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteWorkspace(ws.id);
      if (ws.id === activeWsId) onExitWorkspace();
      await onRefreshAll();
      onToast("发布空间已删除");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  // ---------------- Handlers: Workflows ----------------
  const updateEditingWf = (next: Workflow) => {
    setEditingWf(next);
    setDirtyWf(true);
  };

  const handleCreateBlankWorkflow = () => {
    if (!activeWorkspace) return;
    const step1 = makeDefaultStep("local_shell", 0, []);
    const next: Workflow = {
      id: "",
      workspace_id: activeWorkspace.id,
      name: `自定义发布流程 #${workflows.length + 1}`,
      description: "按需编排任意步骤",
      steps: [step1],
    };
    setEditingWf(next);
    setDirtyWf(true);
    setWfMode("visual");
  };

  const handleImportStepTemplate = (tpl: Workflow) => {
    if (!activeWorkspace) return;
    const cloned: Workflow = {
      ...tpl,
      id: "",
      workspace_id: activeWorkspace.id,
      name: `${tpl.name}`,
      steps: tpl.steps.map((s) => ({ ...s, config: { ...(s.config || {}) } })),
    };
    setEditingWf(cloned);
    setDirtyWf(true);
    setWfMode("visual");
    setShowTplDropdown(false);
    onToast(`已载入模板「${tpl.name}」，可自由增删步骤后保存`);
  };

  const switchWfMode = async (next: "visual" | "yaml") => {
    if (!editingWf || !activeWorkspace) return;
    if (next === "yaml") {
      try {
        const res = await api.workflowToYaml(editingWf);
        setYamlText(res.yaml);
        setWfMode("yaml");
      } catch (e: any) {
        onToast(e.message, "err");
      }
    } else {
      try {
        const res = await api.workflowFromYaml(activeWorkspace.id, yamlText);
        setEditingWf({ ...res.workflow, id: editingWf.id, workspace_id: activeWorkspace.id });
        setDirtyWf(true);
        setWfMode("visual");
      } catch (e: any) {
        onToast(`YAML 语法错误: ${e.message}`, "err");
      }
    }
  };

  const handleSaveWorkflow = async (silent = false): Promise<Workflow | null> => {
    if (!activeWorkspace || !editingWf) return null;
    try {
      let target = editingWf;
      if (wfMode === "yaml") {
        const parsed = await api.workflowFromYaml(activeWorkspace.id, yamlText);
        target = { ...parsed.workflow, id: editingWf.id, workspace_id: activeWorkspace.id };
      }
      const isEdit = Boolean(target.id) && workflows.some((w) => w.id === target.id);
      const res = await api.saveWorkflow(target, isEdit);
      setEditingWf(res.workflow);
      setDirtyWf(false);
      await onRefreshAll();
      if (!silent) onToast("发布流程已保存");
      return res.workflow;
    } catch (e: any) {
      onToast(e.message, "err");
      return null;
    }
  };

  const handleDeleteWorkflow = async (wf: Workflow) => {
    const ok = await onConfirm({
      title: "删除发布流程",
      message: `确认删除发布流程「${wf.name}」？`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteWorkflow(wf.id);
      setDirtyWf(false);
      await onRefreshAll();
      onToast("发布流程已删除");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const parseRuntimeVars = (): Record<string, string> => {
    const vars: Record<string, string> = {};
    for (const raw of runtimeVarsText.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx > 0) vars[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return vars;
  };

  const handleRunWorkflow = () => {
    if (!editingWf || !activeWorkspace) return;
    const enabledSteps = editingWf.steps.filter((s) => s.enabled);
    if (enabledSteps.length === 0) {
      onToast("当前流程没有已启用的步骤，请至少启用一个步骤", "err");
      return;
    }
    const needsServer = enabledSteps.some((s) =>
      ["sftp_upload", "ssh_exec", "native_host_deploy"].includes(s.type)
    );
    if (needsServer && !selectedServerId) {
      onToast("流程包含远程传输或执行步骤，请先在顶部选择目标主机（或前往远程连接添加主机）", "err");
      return;
    }

    const doRun = async () => {
      try {
        let wfToRun = editingWf;
        if (!wfToRun.id || dirtyWf || wfMode === "yaml") {
          const saved = await handleSaveWorkflow(true);
          if (!saved) return;
          wfToRun = saved;
        }
        const extraVars = parseRuntimeVars();
        const res = await api.launchWorkflow({
          workflow_id: wfToRun.id,
          env_id: activeEnvironment?.id,
          server_id: selectedServerId || undefined,
          version: wfRunVersion.trim() || undefined,
          variables: Object.keys(extraVars).length > 0 ? extraVars : undefined,
        });
        onOpenTask(res.task.id);
      } catch (e: any) {
        onToast(e.message, "err");
        if (e.running_task?.id) onOpenTask(e.running_task.id);
      }
    };

    const envLabel = activeEnvironment ? `${activeEnvironment.name}` : "默认环境";
    const srv = servers.find((s) => s.id === selectedServerId);
    if (activeEnvironment?.protected || activeEnvironment?.require_confirm) {
      setProdConfirm({
        open: true,
        actionLabel: `发布流程「${editingWf.name}」`,
        summary: `环境：${envLabel} · 主机：${srv ? `${srv.name} (${srv.host})` : "仅本机"} · 共 ${enabledSteps.length} 个步骤`,
        onConfirm: () => {
          setProdConfirm((s) => ({ ...s, open: false }));
          doRun();
        },
      });
    } else {
      doRun();
    }
  };

  const addStep = (stepType: string) => {
    if (!editingWf) return;
    const step = makeDefaultStep(stepType, editingWf.steps.length, editingWf.steps);
    updateEditingWf({ ...editingWf, steps: [...editingWf.steps, step] });
  };

  const moveStep = (idx: number, delta: number) => {
    if (!editingWf) return;
    const target = idx + delta;
    if (target < 0 || target >= editingWf.steps.length) return;
    const next = [...editingWf.steps];
    [next[idx], next[target]] = [next[target], next[idx]];
    updateEditingWf({ ...editingWf, steps: next });
  };

  const duplicateStep = (idx: number) => {
    if (!editingWf) return;
    const orig = editingWf.steps[idx];
    let newId = `${orig.id}-copy`;
    let n = 2;
    while (editingWf.steps.some((s) => s.id === newId)) {
      newId = `${orig.id}-copy${n++}`;
    }
    const copy: WorkflowStep = {
      ...orig,
      id: newId,
      name: `${orig.name} (副本)`,
      config: JSON.parse(JSON.stringify(orig.config || {})),
    };
    const next = [...editingWf.steps];
    next.splice(idx + 1, 0, copy);
    updateEditingWf({ ...editingWf, steps: next });
  };

  const patchStep = (idx: number, patch: Partial<WorkflowStep>) => {
    if (!editingWf) return;
    const next = [...editingWf.steps];
    next[idx] = { ...next[idx], ...patch };
    updateEditingWf({ ...editingWf, steps: next });
  };

  const patchStepConfig = (idx: number, key: string, value: any) => {
    if (!editingWf) return;
    const next = [...editingWf.steps];
    next[idx] = {
      ...next[idx],
      config: { ...(next[idx].config || {}), [key]: value },
    };
    updateEditingWf({ ...editingWf, steps: next });
  };

  // ---------------- Handlers: Environments ----------------
  const openEnvModal = (env?: Environment) => {
    if (env) {
      setEnvEdit({ ...env });
      setEnvIsEdit(true);
      setEnvVarsText(
        Object.entries(env.variables || {})
          .map(([k, v]) => `${k}=${v}`)
          .join("\n")
      );
    } else {
      setEnvEdit({
        workspace_id: activeWorkspace?.id || "",
        name: "",
        code: "staging",
        env_type: "staging",
        color: "#f59e0b",
        protected: false,
        require_confirm: false,
        deploy_root: "/opt/apps",
        gateway_port: 80,
        run_user: "root",
        server_ids: [],
        variables: {},
        notes: "",
      });
      setEnvIsEdit(false);
      setEnvVarsText("");
    }
    setEnvModal(true);
  };

  const saveEnv = async () => {
    if (!activeWorkspace) return;
    if (!envEdit.name?.trim() || !envEdit.code?.trim()) {
      onToast("请填写环境名称和环境代码", "err");
      return;
    }
    const vars: Record<string, string> = {};
    for (const raw of envVarsText.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx > 0) vars[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    try {
      const payload = { ...envEdit, workspace_id: activeWorkspace.id, variables: vars };
      if (envIsEdit && payload.id) {
        await api.updateEnvironment(payload.id, payload);
      } else {
        const res = await api.createEnvironment(payload);
        onSelectEnv(res.environment.id);
      }
      setEnvModal(false);
      await onRefreshAll();
      onToast(envIsEdit ? "环境配置已更新" : "新环境已创建");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  const deleteEnv = async (env: Environment) => {
    const ok = await onConfirm({
      title: "删除隔离环境",
      message: `确认删除环境「${env.name} (${env.code})」？`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteEnvironment(env.id);
      await onRefreshAll();
      onToast("环境已删除");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  // ---------------- Handlers: Services ----------------
  const openServiceModal = (svc?: Service) => {
    if (svc) {
      setSvcEdit({ ...svc });
      setSvcIsEdit(true);
    } else {
      setSvcEdit({
        workspace_id: activeWorkspace?.id || "",
        id: "",
        name: "",
        group: "default",
        category: "backend",
        type: "java-jar",
        description: "",
        repo_dir: ".",
        build_cmd: "mvn clean package -DskipTests",
        artifact_dir: "",
        artifact_file: "target/app.jar",
        service_name: "",
        port: 8080,
        jvm_opts: "-Xms256m -Xmx512m",
        mount_mode: "subpath",
        mount_path: "",
      });
      setSvcIsEdit(false);
    }
    setSvcModal(true);
  };

  const saveService = async () => {
    if (!activeWorkspace) return;
    try {
      await api.saveService({ ...svcEdit, workspace_id: activeWorkspace.id }, svcIsEdit);
      setSvcModal(false);
      await onRefreshAll();
      onToast(svcIsEdit ? "服务配置已更新" : "服务已添加");
    } catch (e: any) {
      onToast(e.message, "err");
    }
  };

  // Click-to-copy variable chips for the pipeline editor
  const varChips = useMemo(() => {
    const base = [
      "{{workspace.repo_root}}",
      "{{env.deploy_root}}",
      "{{env.gateway_port}}",
      "{{env.code}}",
      "{{server.host}}",
      "{{vars.version}}",
    ];
    if (activeEnvironment?.variables) {
      for (const k of Object.keys(activeEnvironment.variables)) {
        base.push(`{{env.${k}}}`);
      }
    }
    if (editingWf) {
      for (const s of editingWf.steps) {
        if (s.type === "archive_package") {
          base.push(`{{steps.${s.id}.archive_path}}`);
        }
      }
    }
    return base;
  }, [activeEnvironment, editingWf]);

  const copyVarChip = async (expr: string) => {
    const ok = await copyToClipboard(expr);
    onToast(ok ? `已复制变量 ${expr}` : "复制失败", ok ? "ok" : "err");
  };

  // ============================================================================
  // LEVEL 1: 发布空间广场（选择空间进入，或从通用 / ProKeeper 案例模板快速创建）
  // ============================================================================
  if (!enteredWorkspace || !activeWorkspace) {
    return (
      <div className="flex h-full flex-col overflow-hidden">
        {/* Top bar */}
        <header className="surface-panel flex flex-wrap items-center justify-between gap-3 border-b px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-5 w-5 text-sky-400" />
              <h1 className="text-base font-bold tracking-tight">发布空间</h1>
              <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-400">
                {workspaces.length} 个空间
              </span>
            </div>
            <p className="mt-0.5 text-xs text-muted">
              选择一个空间进入发布中心并切换目标环境发布；不绑定特定框架，所有步骤均可自由编排。
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted" />
              <input
                value={spaceQuery}
                onChange={(e) => setSpaceQuery(e.target.value)}
                placeholder="搜索空间名称或代码目录..."
                className="w-56 rounded-lg border border-slate-700/70 bg-slate-900/60 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-sky-500"
              />
            </div>
            <button
              onClick={() => {
                setWsEdit({ name: "", description: "", repo_root: "" });
                setWsIsEdit(false);
                setWsModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 shadow-xs cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新建自定义空间
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-auto p-6 space-y-7">
          {/* Existing Workspaces */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                我的发布空间 · 点击卡片进入发布中心
              </h2>
            </div>

            {filteredSpaces.length === 0 ? (
              <div className="surface-card rounded-2xl border border-dashed p-10 text-center space-y-3">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-400">
                  <Rocket className="h-6 w-6" />
                </div>
                <div className="text-sm font-semibold">
                  {workspaces.length === 0 ? "还没有发布空间" : "没有匹配的空间"}
                </div>
                <div className="mx-auto max-w-md text-xs text-muted">
                  你可以从下方选择一个通用场景模板（或 ProKeeper 完整案例）一键生成空间，然后按需增减、拖拽任意构建与部署步骤。
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {filteredSpaces.map((ws) => {
                  const isProkeeper = ws.preset === "prokeeper-platform";
                  return (
                    <div
                      key={ws.id}
                      onClick={() => {
                        onEnterWorkspace(ws.id);
                        setInnerTab("pipelines");
                      }}
                      className="surface-card group relative flex flex-col justify-between rounded-2xl border p-4 transition hover:border-sky-500/60 hover:shadow-lg cursor-pointer"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                                isProkeeper
                                  ? "border-fuchsia-500/30 bg-fuchsia-500/15 text-fuchsia-400"
                                  : "border-sky-500/30 bg-sky-500/15 text-sky-400"
                              }`}
                            >
                              {isProkeeper ? (
                                <Boxes className="h-4.5 w-4.5" />
                              ) : (
                                <Rocket className="h-4.5 w-4.5" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-semibold">{ws.name}</span>
                                {isProkeeper && (
                                  <span className="shrink-0 rounded bg-fuchsia-500/15 px-1.5 py-0.5 text-[10px] text-fuchsia-300">
                                    案例模板
                                  </span>
                                )}
                              </div>
                              <div className="truncate font-mono text-[10px] text-muted">
                                {ws.id}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100">
                            <button
                              title="编辑空间"
                              onClick={(e) => {
                                e.stopPropagation();
                                setWsEdit({ ...ws });
                                setWsIsEdit(true);
                                setWsModal(true);
                              }}
                              className="rounded-md p-1.5 hover:bg-slate-700/50 cursor-pointer"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              title="删除空间"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteWorkspace(ws);
                              }}
                              className="rounded-md p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <p className="line-clamp-2 text-xs text-muted leading-relaxed">
                          {ws.description || "自定义通用步骤发布空间"}
                        </p>

                        <div className="rounded-lg bg-slate-900/40 px-2.5 py-1.5 font-mono text-[11px] text-muted truncate">
                          目录：{ws.repo_root || "未指定（可在具体步骤中分别配置）"}
                        </div>
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-slate-800/70 pt-3 text-xs">
                        <span className="text-[11px] text-muted">
                          更新于 {new Date(ws.updated_at).toLocaleDateString()}
                        </span>
                        <span className="inline-flex items-center gap-1 font-medium text-sky-400 group-hover:translate-x-0.5 transition">
                          进入发布中心
                          <ArrowRight className="h-3.5 w-3.5" />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Generic + Case Templates */}
          <section className="space-y-3">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                从场景案例模板创建（可二次自由修改任意步骤）
              </h2>
              <p className="mt-0.5 text-[11px] text-muted">
                每个模板都会预置可切换的隔离环境与示例步骤，ProKeeper 只是其中一个多服务实战案例。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-5">
              {SPACE_TEMPLATES.map((tpl) => {
                const Icon = tpl.icon;
                return (
                  <button
                    key={tpl.id}
                    onClick={() => openCreateFromTemplate(tpl)}
                    className="surface-card group flex flex-col justify-between rounded-2xl border p-4 text-left transition hover:border-sky-500/60 hover:-translate-y-0.5 cursor-pointer"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div
                          className={`flex h-8 w-8 items-center justify-center rounded-lg border bg-gradient-to-br ${tpl.accent}`}
                        >
                          <Icon className="h-4 w-4" />
                        </div>
                        <span className="rounded-full border border-slate-700/70 px-2 py-0.5 text-[10px] text-muted">
                          {tpl.tag}
                        </span>
                      </div>
                      <div className="text-xs font-semibold leading-snug">{tpl.title}</div>
                      <p className="text-[11px] text-muted leading-relaxed line-clamp-3">
                        {tpl.summary}
                      </p>
                    </div>

                    <div className="mt-3 space-y-2">
                      <div className="flex flex-wrap gap-1">
                        {tpl.stepsPreview.map((s) => (
                          <span
                            key={s}
                            className="rounded bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-300"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                      <div className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-400 group-hover:underline">
                        <Plus className="h-3 w-3" /> 使用此模板创建
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Template Creation Modal */}
        {templateModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
            onClick={() => setTemplateModal(null)}
          >
            <div
              className="surface-card w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold">从模板创建：{templateModal.title}</h3>
                  <p className="mt-0.5 text-[11px] text-muted">{templateModal.summary}</p>
                </div>
                <button
                  onClick={() => setTemplateModal(null)}
                  className="rounded-lg p-1 text-muted hover:bg-slate-800 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="mb-1 block text-muted">空间名称 *</label>
                  <input
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    placeholder="例如：官网前端 / 订单微服务 / 现场交付"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-muted">
                    本地项目代码目录（可选，供 {"{{workspace.repo_root}}"} 引用）
                  </label>
                  <div className="flex gap-2">
                    <input
                      value={tplRepo}
                      onChange={(e) => setTplRepo(e.target.value)}
                      placeholder="/Users/.../my-project"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono outline-none focus:border-sky-500"
                    />
                    <button
                      onClick={async () => {
                        const dir = await pickDirectory("选择项目代码根目录");
                        if (dir) setTplRepo(dir);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-2 hover:bg-slate-800 cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5" /> 浏览
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => setTemplateModal(null)}
                  className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  取消
                </button>
                <button
                  disabled={creatingTpl}
                  onClick={handleConfirmTemplateCreate}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                >
                  <Rocket className="h-3.5 w-3.5" />
                  {creatingTpl ? "创建中..." : "创建并进入发布中心"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Blank/Edit Workspace Modal */}
        {wsModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
            onClick={() => setWsModal(false)}
          >
            <div
              className="surface-card w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {wsIsEdit ? "编辑发布空间" : "新建自定义发布空间"}
                </h3>
                <button
                  onClick={() => setWsModal(false)}
                  className="rounded-lg p-1 text-muted hover:bg-slate-800 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-3 text-xs">
                <div>
                  <label className="mb-1 block text-muted">空间名称 *</label>
                  <input
                    value={wsEdit.name || ""}
                    onChange={(e) => setWsEdit({ ...wsEdit, name: e.target.value })}
                    placeholder="例如：电商后台 / IoT 网关 / 私有化交付"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-muted">本地代码根目录（可选）</label>
                  <div className="flex gap-2">
                    <input
                      value={wsEdit.repo_root || ""}
                      onChange={(e) => setWsEdit({ ...wsEdit, repo_root: e.target.value })}
                      placeholder="/path/to/repo"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono outline-none focus:border-sky-500"
                    />
                    <button
                      onClick={async () => {
                        const dir = await pickDirectory("选择代码目录");
                        if (dir) setWsEdit((prev) => ({ ...prev, repo_root: dir }));
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-2 hover:bg-slate-800 cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5" /> 浏览
                    </button>
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-muted">描述说明</label>
                  <textarea
                    rows={2}
                    value={wsEdit.description || ""}
                    onChange={(e) => setWsEdit({ ...wsEdit, description: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 outline-none focus:border-sky-500"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setWsModal(false)}
                  className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
                >
                  取消
                </button>
                <button
                  onClick={saveWorkspace}
                  className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                >
                  保存
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // LEVEL 2: 进入发布空间后的「发布中心」（选环境 + 灵活编排步骤 + 服务/资产/记录）
  // ============================================================================
  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top Context Header */}
      <header className="surface-panel shrink-0 border-b px-5 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Left: Back + Workspace Switcher + Environment Switcher */}
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <button
              onClick={onExitWorkspace}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 px-2.5 py-1.5 text-xs text-muted hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              所有空间
            </button>

            <div className="flex items-center gap-1">
              <select
                value={activeWsId}
                onChange={(e) => onEnterWorkspace(e.target.value)}
                className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1.5 text-xs font-semibold outline-none focus:border-sky-500"
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <button
                title="编辑空间设置"
                onClick={() => {
                  setWsEdit({ ...activeWorkspace });
                  setWsIsEdit(true);
                  setWsModal(true);
                }}
                className="rounded-lg p-1.5 text-muted hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
              >
                <Edit3 className="h-3.5 w-3.5" />
              </button>
            </div>

            <span className="text-slate-600">/</span>

            {/* Environment Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/60 p-0.5">
                {environments.map((env) => {
                  const selected = env.id === activeEnvId;
                  return (
                    <button
                      key={env.id}
                      onClick={() => onSelectEnv(env.id)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                        selected
                          ? "bg-sky-600/20 text-sky-300 ring-1 ring-sky-500/40"
                          : "text-muted hover:text-slate-200"
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: env.color }}
                      />
                      {env.name}
                      {env.protected && <Shield className="h-3 w-3 text-rose-400" />}
                    </button>
                  );
                })}
                <button
                  onClick={() => openEnvModal()}
                  title="新增发布环境"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted hover:bg-slate-800 hover:text-sky-300 cursor-pointer"
                >
                  <Plus className="h-3 w-3" /> 环境
                </button>
              </div>

              {activeEnvironment?.protected && (
                <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
                  <ShieldAlert className="h-3 w-3" />
                  受保护环境
                </span>
              )}
            </div>
          </div>

          {/* Right: Target Host Picker */}
          <div className="flex items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 text-muted">
              <ServerIcon className="h-3.5 w-3.5" />
              目标主机
            </span>
            <select
              value={selectedServerId}
              onChange={(e) => setSelectedServerId(e.target.value)}
              className="max-w-[240px] rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1.5 text-xs outline-none focus:border-sky-500"
            >
              {boundServers.length === 0 && <option value="">（尚未配置主机）</option>}
              {boundServers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.host}:{s.port})
                </option>
              ))}
            </select>
            {boundServers.length === 0 && (
              <button
                onClick={onGoRemote}
                className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25 cursor-pointer"
              >
                + 去添加主机
              </button>
            )}
          </div>
        </div>

        {/* Sub-Tabs Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-1 text-xs">
            {(
              [
                {
                  key: "pipelines",
                  label: "发布流程（自由步骤编排）",
                  icon: GitBranch,
                  count: workflows.length,
                },
                {
                  key: "services",
                  label: "多服务清单",
                  icon: Boxes,
                  count: services.length,
                },
                {
                  key: "environments",
                  label: "环境与变量",
                  icon: Layers,
                  count: environments.length,
                },
                {
                  key: "assets",
                  label: "版本与包资产",
                  icon: Archive,
                },
                {
                  key: "history",
                  label: "发布记录",
                  icon: History,
                  count: tasks.filter((t) => t.status === "running").length || undefined,
                },
              ] as Array<{
                key: SpaceInnerTab;
                label: string;
                icon: React.ComponentType<any>;
                count?: number;
              }>
            ).map((tab) => {
              const Icon = tab.icon;
              const active = innerTab === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setInnerTab(tab.key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition cursor-pointer ${
                    active
                      ? "bg-sky-600 text-white shadow-xs"
                      : "text-muted hover:bg-slate-800/60 hover:text-slate-100"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                  {typeof tab.count === "number" && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                        active ? "bg-white/20 text-white" : "bg-slate-800 text-muted"
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {activeEnvironment && (
            <div className="hidden xl:flex items-center gap-3 font-mono text-[11px] text-muted">
              <span>部署根目录：{activeEnvironment.deploy_root}</span>
              <span>网关端口：{activeEnvironment.gateway_port}</span>
              <span>代码目录：{activeWorkspace.repo_root || "-"}</span>
            </div>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex-1 overflow-auto p-5">
        {/* ============================================================ */}
        {/* TAB 1: FLEXIBLE VISUAL STEP PIPELINE BUILDER                  */}
        {/* ============================================================ */}
        {innerTab === "pipelines" && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left Pipeline List */}
            <aside className="lg:col-span-3 space-y-3">
              <div className="surface-card rounded-2xl border p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold">
                    空间流程 ({workflows.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={handleCreateBlankWorkflow}
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" /> 新建
                    </button>
                    {wfTemplates.length > 0 && (
                      <div className="relative">
                        <button
                          onClick={() => setShowTplDropdown((v) => !v)}
                          className="inline-flex items-center gap-0.5 rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-muted hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
                        >
                          模板
                          <ChevronDown className="h-3 w-3" />
                        </button>
                        {showTplDropdown && (
                          <div className="surface-elevated absolute right-0 top-8 z-30 w-60 rounded-xl border p-1.5 shadow-2xl space-y-1">
                            <div className="px-2 py-1 text-[10px] font-semibold uppercase text-muted">
                              导入步骤流程模板
                            </div>
                            {wfTemplates.map((tpl) => (
                              <button
                                key={tpl.id}
                                onClick={() => handleImportStepTemplate(tpl)}
                                className="w-full rounded-lg px-2.5 py-2 text-left text-xs hover:bg-sky-500/15 cursor-pointer"
                              >
                                <div className="font-medium truncate">{tpl.name}</div>
                                <div className="text-[10px] text-muted">
                                  {tpl.steps.length} 个步骤
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {workflows.length === 0 && !editingWf ? (
                  <div className="rounded-xl border border-dashed border-slate-700/80 p-5 text-center space-y-2">
                    <div className="text-xs text-muted">该空间还没有发布流程</div>
                    <button
                      onClick={handleCreateBlankWorkflow}
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs text-white hover:bg-sky-500 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" /> 创建第一条流程
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {workflows.map((wf) => {
                      const active = editingWf?.id === wf.id;
                      const enabledCount = wf.steps.filter((s) => s.enabled).length;
                      return (
                        <div
                          key={wf.id}
                          onClick={() => {
                            setEditingWf(wf);
                            setDirtyWf(false);
                            setWfMode("visual");
                          }}
                          className={`group flex items-start justify-between gap-2 rounded-xl border p-2.5 text-xs transition cursor-pointer ${
                            active
                              ? "border-sky-500/60 bg-sky-500/10"
                              : "border-slate-800/80 hover:bg-slate-800/40"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{wf.name}</div>
                            <div className="mt-0.5 text-[11px] text-muted">
                              {enabledCount}/{wf.steps.length} 个启用步骤
                            </div>
                          </div>
                          <button
                            title="删除流程"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteWorkflow(wf);
                            }}
                            className="rounded p-1 text-rose-400 opacity-0 group-hover:opacity-100 hover:bg-rose-500/15 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}

                    {editingWf && !editingWf.id && (
                      <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-2.5 text-xs">
                        <div className="font-medium text-amber-300 truncate">
                          * {editingWf.name}（未保存）
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted">
                          {editingWf.steps.length} 个步骤
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Environment Quick Summary Card */}
              {activeEnvironment && (
                <div className="surface-card rounded-2xl border p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: activeEnvironment.color }}
                      />
                      当前环境：{activeEnvironment.name}
                    </span>
                    <button
                      onClick={() => openEnvModal(activeEnvironment)}
                      className="text-[11px] text-sky-400 hover:underline cursor-pointer"
                    >
                      编辑
                    </button>
                  </div>
                  <div className="space-y-1 font-mono text-[11px] text-muted">
                    <div className="truncate">deploy_root: {activeEnvironment.deploy_root}</div>
                    <div>gateway_port: {activeEnvironment.gateway_port}</div>
                    <div>
                      环境变量: {Object.keys(activeEnvironment.variables || {}).length} 项
                    </div>
                  </div>
                </div>
              )}
            </aside>

            {/* Right Visual Step Builder Canvas */}
            <section className="lg:col-span-9 space-y-4">
              {!editingWf ? (
                <div className="surface-card rounded-2xl border p-12 text-center space-y-3">
                  <GitBranch className="mx-auto h-8 w-8 text-sky-400/70" />
                  <div className="text-sm font-semibold">创建你的第一条步骤发布流水线</div>
                  <p className="mx-auto max-w-md text-xs text-muted">
                    将构建、打包、上传、远端脚本、健康探活像积木一样按需组合，切换不同环境即可复用同一套流程发布。
                  </p>
                  <button
                    onClick={handleCreateBlankWorkflow}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                  >
                    <Plus className="h-4 w-4" /> 新建发布流程
                  </button>
                </div>
              ) : (
                <>
                  {/* Pipeline Action Header */}
                  <div className="surface-card rounded-2xl border p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex-1 min-w-[220px] space-y-1.5">
                        <input
                          value={editingWf.name}
                          onChange={(e) =>
                            updateEditingWf({ ...editingWf, name: e.target.value })
                          }
                          placeholder="流程名称"
                          className="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-base font-bold outline-none hover:border-slate-700 focus:border-sky-500 focus:bg-slate-900/60"
                        />
                        <input
                          value={editingWf.description || ""}
                          onChange={(e) =>
                            updateEditingWf({ ...editingWf, description: e.target.value })
                          }
                          placeholder="一句话描述此流程的用途..."
                          className="w-full rounded-lg border border-transparent bg-transparent px-2 py-0.5 text-xs text-muted outline-none hover:border-slate-700 focus:border-sky-500 focus:bg-slate-900/60"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <input
                          value={wfRunVersion}
                          onChange={(e) => setWfRunVersion(e.target.value)}
                          placeholder="版本号（留空自动生成）"
                          className="w-40 rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
                        />
                        <button
                          onClick={() => switchWfMode(wfMode === "visual" ? "yaml" : "visual")}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
                        >
                          <Code2 className="h-3.5 w-3.5" />
                          {wfMode === "visual" ? "切换 YAML" : "切换可视化"}
                        </button>
                        <button
                          onClick={() => handleSaveWorkflow(false)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 font-medium cursor-pointer ${
                            dirtyWf
                              ? "border-amber-500/60 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                              : "border-slate-700 hover:bg-slate-800"
                          }`}
                        >
                          <Save className="h-3.5 w-3.5" />
                          {dirtyWf ? "保存更改 *" : "已保存"}
                        </button>
                        <button
                          onClick={handleRunWorkflow}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 font-semibold text-white hover:bg-emerald-500 shadow-sm cursor-pointer"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          立即发布{activeEnvironment ? `（${activeEnvironment.name}）` : ""}
                        </button>
                      </div>
                    </div>

                    {/* Template variable chips + optional runtime overrides */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2.5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-muted">可用变量（点击复制）：</span>
                        {varChips.map((chip) => (
                          <button
                            key={chip}
                            onClick={() => copyVarChip(chip)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 bg-slate-900/60 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:border-sky-500/60 hover:bg-sky-500/10 cursor-pointer"
                          >
                            {chip}
                            <Copy className="h-2.5 w-2.5 opacity-60" />
                          </button>
                        ))}
                      </div>
                      <button
                        onClick={() => setShowRuntimeVars((v) => !v)}
                        className="inline-flex items-center gap-1 text-muted hover:text-sky-300 cursor-pointer shrink-0"
                      >
                        {showRuntimeVars ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        临时发布变量
                      </button>
                    </div>

                    {showRuntimeVars && (
                      <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3 space-y-1.5 text-xs">
                        <div className="text-[11px] text-muted">
                          每行一个 <code className="text-sky-300">KEY=VALUE</code>，步骤中通过{" "}
                          <code className="text-sky-300">{"{{vars.KEY}}"}</code> 引用（如 BRANCH=main）：
                        </div>
                        <textarea
                          rows={2}
                          value={runtimeVarsText}
                          onChange={(e) => setRuntimeVarsText(e.target.value)}
                          placeholder={"BRANCH=main\nTAG=latest"}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950/60 p-2 font-mono text-xs outline-none focus:border-sky-500"
                        />
                      </div>
                    )}
                  </div>

                  {/* YAML Mode */}
                  {wfMode === "yaml" ? (
                    <div className="surface-card rounded-2xl border p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs text-muted">
                        <span>YAML 双向同步编辑（支持粘贴复用、版本管理）</span>
                        <button
                          onClick={async () => {
                            const ok = await copyToClipboard(yamlText);
                            onToast(ok ? "已复制 YAML" : "复制失败", ok ? "ok" : "err");
                          }}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 hover:bg-slate-800 cursor-pointer"
                        >
                          <Copy className="h-3 w-3" /> 复制 YAML
                        </button>
                      </div>
                      <textarea
                        rows={22}
                        value={yamlText}
                        onChange={(e) => {
                          setYamlText(e.target.value);
                          setDirtyWf(true);
                        }}
                        spellCheck={false}
                        className="w-full rounded-xl border border-slate-700 bg-[#080c14] p-4 font-mono text-xs leading-relaxed text-emerald-300 outline-none focus:border-sky-500"
                      />
                    </div>
                  ) : (
                    /* Visual Step Chain */
                    <div className="space-y-2">
                      {editingWf.steps.map((step, idx) => {
                        const meta = getStepMeta(step.type);
                        const StepIcon = meta.icon;
                        const advOpen = Boolean(expandedAdvSteps[step.id]);
                        return (
                          <React.Fragment key={`${step.id}-${idx}`}>
                            <div
                              className={`surface-card rounded-2xl border p-4 transition ${
                                step.enabled ? "" : "opacity-55"
                              }`}
                            >
                              {/* Step Header */}
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/70">
                                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-800 font-mono text-[11px] font-bold text-slate-200">
                                    {idx + 1}
                                  </span>

                                  <span
                                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium shrink-0 ${meta.badgeClass}`}
                                  >
                                    <StepIcon className="h-3 w-3" />
                                    {meta.shortLabel}
                                  </span>

                                  <input
                                    value={step.name}
                                    onChange={(e) => patchStep(idx, { name: e.target.value })}
                                    className="min-w-[160px] flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-semibold outline-none hover:border-slate-700 focus:border-sky-500 focus:bg-slate-900/60"
                                  />

                                  <div className="flex items-center gap-1 text-[10px] text-muted">
                                    <span>ID:</span>
                                    <input
                                      value={step.id}
                                      onChange={(e) => patchStep(idx, { id: e.target.value })}
                                      className="w-28 rounded border border-slate-800 bg-slate-900/60 px-1.5 py-0.5 font-mono text-[10px] outline-none focus:border-sky-500"
                                    />
                                  </div>
                                </div>

                                {/* Step Toolbar */}
                                <div className="flex items-center gap-1 text-xs shrink-0">
                                  <label className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 px-2 py-1 text-[11px] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={step.enabled}
                                      onChange={(e) =>
                                        patchStep(idx, { enabled: e.target.checked })
                                      }
                                    />
                                    启用
                                  </label>
                                  <button
                                    title="上移"
                                    disabled={idx === 0}
                                    onClick={() => moveStep(idx, -1)}
                                    className="rounded-md p-1.5 hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowUp className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    title="下移"
                                    disabled={idx === editingWf.steps.length - 1}
                                    onClick={() => moveStep(idx, 1)}
                                    className="rounded-md p-1.5 hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowDown className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    title="复制步骤"
                                    onClick={() => duplicateStep(idx)}
                                    className="rounded-md p-1.5 hover:bg-slate-800 cursor-pointer"
                                  >
                                    <Copy className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    title="高级策略（超时 / 失败处理）"
                                    onClick={() =>
                                      setExpandedAdvSteps((m) => ({
                                        ...m,
                                        [step.id]: !m[step.id],
                                      }))
                                    }
                                    className={`rounded-md p-1.5 hover:bg-slate-800 cursor-pointer ${
                                      advOpen ? "text-sky-400" : "text-muted"
                                    }`}
                                  >
                                    <Settings2 className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    title="删除步骤"
                                    onClick={() => {
                                      const next = editingWf.steps.filter((_, i) => i !== idx);
                                      updateEditingWf({ ...editingWf, steps: next });
                                    }}
                                    className="rounded-md p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>

                              {/* Step Body by Type */}
                              <div className="mt-3 space-y-2.5 text-xs">
                                {step.type === "local_shell" && (
                                  <>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-muted">
                                        执行工作目录 (cwd)
                                      </label>
                                      <div className="flex gap-2">
                                        <input
                                          value={step.config?.cwd || ""}
                                          onChange={(e) =>
                                            patchStepConfig(idx, "cwd", e.target.value)
                                          }
                                          placeholder="{{workspace.repo_root}}"
                                          className="flex-1 rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
                                        />
                                        <button
                                          onClick={async () => {
                                            const dir = await pickDirectory("选择命令执行目录");
                                            if (dir) patchStepConfig(idx, "cwd", dir);
                                          }}
                                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer"
                                        >
                                          <FolderOpen className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-muted">
                                        本机命令 / 脚本
                                      </label>
                                      <textarea
                                        rows={3}
                                        value={step.config?.command || ""}
                                        onChange={(e) =>
                                          patchStepConfig(idx, "command", e.target.value)
                                        }
                                        spellCheck={false}
                                        placeholder="pnpm install && pnpm build"
                                        className="w-full rounded-lg border border-slate-700 bg-[#080c14] p-2.5 font-mono text-xs text-sky-200 outline-none focus:border-sky-500"
                                      />
                                    </div>
                                  </>
                                )}

                                {step.type === "archive_package" && (
                                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                    <div>
                                      <label className="mb-1 block text-[11px] text-muted">
                                        待打包目录或文件路径
                                      </label>
                                      <div className="flex gap-1.5">
                                        <input
                                          value={step.config?.source_path || ""}
                                          onChange={(e) =>
                                            patchStepConfig(idx, "source_path", e.target.value)
                                          }
                                          placeholder="{{workspace.repo_root}}/dist"
                                          className="flex-1 rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
                                        />
                                        <button
                                          onClick={async () => {
                                            const dir = await pickDirectory("选择要打包的目录");
                                            if (dir) patchStepConfig(idx, "source_path", dir);
                                          }}
                                          className="rounded-lg border border-slate-700 px-2 hover:bg-slate-800 cursor-pointer"
                                        >
                                          <FolderOpen className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-muted">
                                        输出包名（不含 .tar.gz）
                                      </label>
                                      <input
                                        value={step.config?.package_name || ""}
                                        onChange={(e) =>
                                          patchStepConfig(idx, "package_name", e.target.value)
                                        }
                                        placeholder="web-{{vars.version}}"
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
                                      />
                                    </div>
                                  </div>
                                )}

                                {step.type === "sftp_upload" && (
                                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                    <div>
                                      <label className="mb-1 block text-[11px] text-muted">
                                        本地文件路径（可引用上游打包变量）
                                      </label>
                                      <div className="flex gap-1.5">
                                        <input
                                          value={step.config?.local_path || ""}
                                          onChange={(e) =>
                                            patchStepConfig(idx, "local_path", e.target.value)
                                          }
                                          placeholder="{{steps.step-pack.archive_path}}"
                                          className="flex-1 rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
                                        />
                                        <button
                                          onClick={async () => {
                                            const f = await pickFile("选择本地文件");
                                            if (f) patchStepConfig(idx, "local_path", f);
                                          }}
                                          className="rounded-lg border border-slate-700 px-2 hover:bg-slate-800 cursor-pointer"
                                        >
                                          <FolderOpen className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-muted">
                                        远端目标路径
                                      </label>
                                      <input
                                        value={step.config?.remote_path || ""}
                                        onChange={(e) =>
                                          patchStepConfig(idx, "remote_path", e.target.value)
                                        }
                                        placeholder="{{env.deploy_root}}/packages/app-{{vars.version}}.tar.gz"
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
                                      />
                                    </div>
                                  </div>
                                )}

                                {step.type === "ssh_exec" && (
                                  <div className="space-y-2">
                                    <div className="flex items-center justify-between">
                                      <label className="text-[11px] text-muted">
                                        远端 Bash 脚本（在目标主机执行）
                                      </label>
                                      <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={Boolean(step.config?.use_sudo)}
                                          onChange={(e) =>
                                            patchStepConfig(idx, "use_sudo", e.target.checked)
                                          }
                                        />
                                        使用 sudo 提权执行
                                      </label>
                                    </div>
                                    <textarea
                                      rows={4}
                                      value={step.config?.script || ""}
                                      onChange={(e) =>
                                        patchStepConfig(idx, "script", e.target.value)
                                      }
                                      spellCheck={false}
                                      placeholder={"set -e\ncd {{env.deploy_root}}\n..."}
                                      className="w-full rounded-lg border border-slate-700 bg-[#080c14] p-2.5 font-mono text-xs text-violet-200 outline-none focus:border-sky-500"
                                    />
                                  </div>
                                )}

                                {step.type === "http_health_check" && (
                                  <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                                    <div className="md:col-span-6">
                                      <label className="mb-1 block text-[11px] text-muted">
                                        探活 URL
                                      </label>
                                      <input
                                        value={step.config?.url || ""}
                                        onChange={(e) =>
                                          patchStepConfig(idx, "url", e.target.value)
                                        }
                                        placeholder="http://{{server.host}}:{{env.gateway_port}}/health"
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
                                      />
                                    </div>
                                    <div className="md:col-span-2">
                                      <label className="mb-1 block text-[11px] text-muted">
                                        期望状态码
                                      </label>
                                      <input
                                        type="number"
                                        value={step.config?.expect_status ?? 200}
                                        onChange={(e) =>
                                          patchStepConfig(
                                            idx,
                                            "expect_status",
                                            Number(e.target.value) || 200
                                          )
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs"
                                      />
                                    </div>
                                    <div className="md:col-span-2">
                                      <label className="mb-1 block text-[11px] text-muted">
                                        重试次数
                                      </label>
                                      <input
                                        type="number"
                                        value={step.config?.retries ?? 5}
                                        onChange={(e) =>
                                          patchStepConfig(
                                            idx,
                                            "retries",
                                            Number(e.target.value) || 1
                                          )
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs"
                                      />
                                    </div>
                                    <div className="md:col-span-2">
                                      <label className="mb-1 block text-[11px] text-muted">
                                        间隔 (秒)
                                      </label>
                                      <input
                                        type="number"
                                        value={step.config?.interval_sec ?? 3}
                                        onChange={(e) =>
                                          patchStepConfig(
                                            idx,
                                            "interval_sec",
                                            Number(e.target.value) || 1
                                          )
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs"
                                      />
                                    </div>
                                  </div>
                                )}

                                {step.type === "sleep" && (
                                  <div className="flex items-center gap-3">
                                    <label className="text-[11px] text-muted">等待时长（秒）：</label>
                                    <input
                                      type="number"
                                      min={1}
                                      value={step.config?.seconds ?? 3}
                                      onChange={(e) =>
                                        patchStepConfig(
                                          idx,
                                          "seconds",
                                          Number(e.target.value) || 1
                                        )
                                      }
                                      className="w-28 rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-xs"
                                    />
                                  </div>
                                )}

                                {step.type === "native_host_deploy" && (
                                  <div className="space-y-2.5">
                                    <div className="flex flex-wrap items-center gap-4 text-[11px]">
                                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={Boolean(step.config?.skip_build)}
                                          onChange={(e) =>
                                            patchStepConfig(idx, "skip_build", e.target.checked)
                                          }
                                        />
                                        跳过本地构建（复用产物）
                                      </label>
                                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={step.config?.sync_config !== false}
                                          onChange={(e) =>
                                            patchStepConfig(idx, "sync_config", e.target.checked)
                                          }
                                        />
                                        同步配置模板
                                      </label>
                                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={step.config?.update_nginx !== false}
                                          onChange={(e) =>
                                            patchStepConfig(idx, "update_nginx", e.target.checked)
                                          }
                                        />
                                        同步刷新 Nginx 网关
                                      </label>
                                    </div>

                                    {services.length === 0 ? (
                                      <div className="rounded-lg border border-dashed border-slate-700 p-2.5 text-[11px] text-muted">
                                        当前空间尚未定义「多服务清单」，你可以切换到上方「多服务清单」添加服务，或改用「本地命令 + SFTP + 远端脚本」步骤。
                                      </div>
                                    ) : (
                                      <div className="space-y-1.5">
                                        <div className="flex items-center justify-between text-[11px] text-muted">
                                          <span>
                                            勾选要发布的服务（留空默认发布全部非可选服务）：
                                          </span>
                                          <button
                                            onClick={() =>
                                              patchStepConfig(
                                                idx,
                                                "service_ids",
                                                services
                                                  .filter((s) => !s.optional)
                                                  .map((s) => s.id)
                                              )
                                            }
                                            className="text-sky-400 hover:underline cursor-pointer"
                                          >
                                            全选默认
                                          </button>
                                        </div>
                                        <div className="flex flex-wrap gap-1.5">
                                          {services.map((svc) => {
                                            const list: string[] = Array.isArray(
                                              step.config?.service_ids
                                            )
                                              ? step.config.service_ids
                                              : [];
                                            const checked = list.includes(svc.id);
                                            return (
                                              <button
                                                key={svc.id}
                                                onClick={() => {
                                                  const next = checked
                                                    ? list.filter((x) => x !== svc.id)
                                                    : [...list, svc.id];
                                                  patchStepConfig(idx, "service_ids", next);
                                                }}
                                                className={`rounded-md border px-2 py-1 text-[11px] transition cursor-pointer ${
                                                  checked
                                                    ? "border-fuchsia-500/60 bg-fuchsia-500/20 text-fuchsia-200"
                                                    : "border-slate-700/70 text-muted hover:text-slate-200"
                                                }`}
                                              >
                                                {svc.name || svc.id}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Advanced Policy (collapsible) */}
                                {advOpen && (
                                  <div className="mt-2 grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-slate-900/40 p-3 md:grid-cols-12">
                                    <div className="md:col-span-3">
                                      <label className="mb-1 block text-[11px] text-muted">
                                        超时时间 (秒)
                                      </label>
                                      <input
                                        type="number"
                                        min={5}
                                        value={step.timeout_sec ?? 300}
                                        onChange={(e) =>
                                          patchStep(idx, {
                                            timeout_sec: Number(e.target.value) || 300,
                                          })
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-950/60 px-2.5 py-1 font-mono text-xs"
                                      />
                                    </div>
                                    <div className="md:col-span-3 flex items-end pb-1.5">
                                      <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={Boolean(step.continue_on_error)}
                                          onChange={(e) =>
                                            patchStep(idx, {
                                              continue_on_error: e.target.checked,
                                            })
                                          }
                                        />
                                        失败后继续执行后续步骤
                                      </label>
                                    </div>
                                    <div className="md:col-span-6">
                                      <label className="mb-1 block text-[11px] text-muted">
                                        失败补偿/通知命令（可选，本机执行）
                                      </label>
                                      <input
                                        value={step.on_failure_cmd || ""}
                                        onChange={(e) =>
                                          patchStep(idx, {
                                            on_failure_cmd: e.target.value || null,
                                          })
                                        }
                                        placeholder="例如：curl -X POST https://webhook..."
                                        className="w-full rounded-lg border border-slate-700 bg-slate-950/60 px-2.5 py-1 font-mono text-xs"
                                      />
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Connector Arrow */}
                            {idx < editingWf.steps.length - 1 && (
                              <div className="flex justify-center py-0.5">
                                <div className="h-4 w-0.5 bg-slate-700/80" />
                              </div>
                            )}
                          </React.Fragment>
                        );
                      })}

                      {/* Add Step Palette */}
                      <div className="surface-card rounded-2xl border border-dashed p-4 space-y-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-muted">
                            + 添加发布步骤（点击即追加到流程末尾，可随时调整顺序）
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {STEP_CATALOG.map((st) => {
                            const Icon = st.icon;
                            return (
                              <button
                                key={st.value}
                                title={st.hint}
                                onClick={() => addStep(st.value)}
                                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:brightness-125 cursor-pointer ${st.badgeClass}`}
                              >
                                <Plus className="h-3 w-3" />
                                <Icon className="h-3.5 w-3.5" />
                                {st.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 2: MULTI-SERVICE LIST (Optional / ProKeeper Case Support) */}
        {/* ============================================================ */}
        {innerTab === "services" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-muted">
                当前空间已登记 <strong className="text-sky-400">{services.length}</strong>{" "}
                个服务模块。纯自定义流程空间无需登记服务；多微服务项目可在此集中管理并一键批量发布。
              </div>
              <button
                onClick={() => openServiceModal()}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> 添加服务定义
              </button>
            </div>

            {services.length === 0 ? (
              <div className="surface-card rounded-2xl border border-dashed p-10 text-center space-y-3">
                <Boxes className="mx-auto h-8 w-8 text-muted" />
                <div className="text-sm font-semibold">当前空间暂无服务清单</div>
                <p className="mx-auto max-w-md text-xs text-muted">
                  你可以直接在「发布流程」中自由编排步骤发布；如果你的项目包含多个微服务/微前端需要统一版本与启停管理，可点击上方「添加服务定义」。
                </p>
              </div>
            ) : (
              <>
                <DeployPage
                  workspace={activeWorkspace}
                  environment={activeEnvironment}
                  services={services}
                  servers={servers}
                  workflows={workflows}
                  servicesOnly
                  externalServerId={selectedServerId}
                  onRefreshAll={onRefreshAll}
                  onOpenTask={onOpenTask}
                  onNavigate={(tab) => {
                    if (tab === "servers") onGoRemote();
                  }}
                  onConfirm={onConfirm}
                  onToast={onToast}
                />

                {/* Service Definition Management Table */}
                <div className="surface-card rounded-2xl border p-4 space-y-3">
                  <div className="text-xs font-semibold">服务配置定义编辑</div>
                  <div className="overflow-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-800 text-[11px] text-muted">
                        <tr>
                          <th className="py-2 pr-3">ID / 名称</th>
                          <th className="py-2 pr-3">类型</th>
                          <th className="py-2 pr-3">代码子目录</th>
                          <th className="py-2 pr-3">构建命令</th>
                          <th className="py-2 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {services.map((svc) => (
                          <tr key={svc.id}>
                            <td className="py-2 pr-3">
                              <div className="font-medium">{svc.name}</div>
                              <div className="font-mono text-[10px] text-muted">{svc.id}</div>
                            </td>
                            <td className="py-2 pr-3 font-mono text-[11px]">{svc.type}</td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-muted">
                              {svc.repo_dir}
                            </td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-muted max-w-xs truncate">
                              {svc.build_cmd}
                            </td>
                            <td className="py-2 text-right space-x-1">
                              <button
                                onClick={() => openServiceModal(svc)}
                                className="rounded p-1 hover:bg-slate-800 cursor-pointer"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                onClick={async () => {
                                  const ok = await onConfirm({
                                    title: "删除服务定义",
                                    message: `确认从当前空间删除服务「${svc.name} (${svc.id})」？`,
                                    confirmLabel: "删除",
                                    danger: true,
                                  });
                                  if (!ok) return;
                                  try {
                                    await api.deleteService(activeWorkspace.id, svc.id);
                                    await onRefreshAll();
                                    onToast("服务已删除");
                                  } catch (e: any) {
                                    onToast(e.message, "err");
                                  }
                                }}
                                className="rounded p-1 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 3: ENVIRONMENTS & ISOLATED VARIABLES                      */}
        {/* ============================================================ */}
        {innerTab === "environments" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-xs text-muted">
                每个环境独立维护部署根目录、网关端口、绑定主机列表、自定义环境变量与生产防误触保护。
              </div>
              <button
                onClick={() => openEnvModal()}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> 新增隔离环境
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {environments.map((env) => {
                const isCurrent = env.id === activeEnvId;
                const envServers = servers.filter((s) => env.server_ids.includes(s.id));
                return (
                  <div
                    key={env.id}
                    className={`surface-card rounded-2xl border p-4 space-y-3 text-xs ${
                      isCurrent ? "border-sky-500/60" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-3 w-3 rounded-full"
                          style={{ backgroundColor: env.color }}
                        />
                        <div>
                          <div className="font-semibold text-sm flex items-center gap-1.5">
                            {env.name}
                            {env.protected && (
                              <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-300">
                                受保护
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-muted">
                            code: {env.code} · {env.env_type}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => openEnvModal(env)}
                          className="rounded p-1 hover:bg-slate-800 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => deleteEnv(env)}
                          className="rounded p-1 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1 rounded-xl bg-slate-900/40 p-2.5 font-mono text-[11px] text-muted">
                      <div>deploy_root: {env.deploy_root}</div>
                      <div>gateway_port: {env.gateway_port} · run_user: {env.run_user}</div>
                      <div>
                        绑定主机：
                        {envServers.length > 0
                          ? envServers.map((s) => s.name).join(", ")
                          : "未限定（可使用全部主机）"}
                      </div>
                    </div>

                    {Object.keys(env.variables || {}).length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(env.variables).map(([k, v]) => (
                          <span
                            key={k}
                            className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
                          >
                            {k}={v}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[11px] text-muted truncate">{env.notes || ""}</span>
                      {!isCurrent ? (
                        <button
                          onClick={() => {
                            onSelectEnv(env.id);
                            setInnerTab("pipelines");
                          }}
                          className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25 cursor-pointer"
                        >
                          切换到此环境
                        </button>
                      ) : (
                        <span className="shrink-0 text-[11px] font-medium text-emerald-400">
                          当前选中
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 4: RELEASES & LOCAL PACKAGES ASSETS                       */}
        {/* ============================================================ */}
        {innerTab === "assets" && (
          <AssetsPage
            workspace={activeWorkspace}
            environment={activeEnvironment}
            services={services}
            servers={servers}
            onOpenTask={onOpenTask}
            onConfirm={onConfirm}
            onToast={onToast}
          />
        )}

        {/* ============================================================ */}
        {/* TAB 5: DEPLOY HISTORY & LIVE TASKS                            */}
        {/* ============================================================ */}
        {innerTab === "history" && (
          <div className="space-y-4">
            {tasks.filter((t) => t.status === "running").length > 0 && (
              <div className="surface-card rounded-2xl border border-sky-500/40 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-sky-300">
                  <Activity className="h-4 w-4 animate-pulse" />
                  正在执行中的发布任务
                </div>
                {tasks
                  .filter((t) => t.status === "running")
                  .map((t) => (
                    <div
                      key={t.id}
                      onClick={() => onOpenTask(t.id)}
                      className="flex items-center justify-between rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs cursor-pointer hover:bg-sky-500/15"
                    >
                      <div>
                        <div className="font-semibold">{t.title}</div>
                        <div className="text-[11px] text-muted">
                          阶段：{t.stage} · 进度 {t.percent}%
                        </div>
                      </div>
                      <span className="text-sky-300 font-medium">查看实时日志 →</span>
                    </div>
                  ))}
              </div>
            )}

            <div className="surface-card rounded-2xl border p-4 space-y-3">
              <div className="text-xs font-semibold">历史发布审计记录 ({history.length})</div>
              {history.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted">
                  当前空间暂无发布历史记录
                </div>
              ) : (
                <div className="overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-[11px] text-muted">
                      <tr>
                        <th className="py-2 pr-3">状态</th>
                        <th className="py-2 pr-3">任务标题</th>
                        <th className="py-2 pr-3">版本</th>
                        <th className="py-2 pr-3">目标主机</th>
                        <th className="py-2 pr-3">耗时</th>
                        <th className="py-2 text-right">时间</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {history.map((h) => (
                        <tr
                          key={h.id}
                          onClick={() => onOpenTask(h.task_id)}
                          className="hover:bg-slate-800/40 cursor-pointer"
                        >
                          <td className="py-2.5 pr-3">
                            {h.status === "success" ? (
                              <span className="inline-flex items-center gap-1 text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" /> 成功
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-rose-400">
                                <XCircle className="h-3.5 w-3.5" /> {h.status}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pr-3 font-medium">{h.title}</td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-sky-300">
                            {h.version || "-"}
                          </td>
                          <td className="py-2.5 pr-3 text-muted">{h.server_name || "-"}</td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-muted">
                            {(h.duration_ms / 1000).toFixed(1)}s
                          </td>
                          <td className="py-2.5 text-right text-[11px] text-muted">
                            {new Date(h.started_at).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Production Guard Modal */}
      <ConfirmProdModal
        open={prodConfirm.open}
        envName={activeEnvironment?.name || "生产环境"}
        actionLabel={prodConfirm.actionLabel}
        summary={prodConfirm.summary}
        onCancel={() => setProdConfirm((s) => ({ ...s, open: false }))}
        onConfirm={prodConfirm.onConfirm}
      />

      {/* Workspace Edit Modal */}
      {wsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          onClick={() => setWsModal(false)}
        >
          <div
            className="surface-card w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">编辑发布空间</h3>
              <button
                onClick={() => setWsModal(false)}
                className="rounded-lg p-1 text-muted hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-muted">空间名称 *</label>
                <input
                  value={wsEdit.name || ""}
                  onChange={(e) => setWsEdit({ ...wsEdit, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">本地代码根目录</label>
                <div className="flex gap-2">
                  <input
                    value={wsEdit.repo_root || ""}
                    onChange={(e) => setWsEdit({ ...wsEdit, repo_root: e.target.value })}
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono"
                  />
                  <button
                    onClick={async () => {
                      const dir = await pickDirectory("选择代码目录");
                      if (dir) setWsEdit((prev) => ({ ...prev, repo_root: dir }));
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-2 hover:bg-slate-800 cursor-pointer"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> 浏览
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-muted">空间描述</label>
                <textarea
                  rows={2}
                  value={wsEdit.description || ""}
                  onChange={(e) => setWsEdit({ ...wsEdit, description: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setWsModal(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={saveWorkspace}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Environment Add/Edit Modal */}
      {envModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          onClick={() => setEnvModal(false)}
        >
          <div
            className="surface-card max-h-[90vh] w-full max-w-xl overflow-auto rounded-2xl border p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {envIsEdit ? "编辑发布环境" : "新增隔离环境"}
              </h3>
              <button
                onClick={() => setEnvModal(false)}
                className="rounded-lg p-1 text-muted hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!envIsEdit && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-muted">快捷预设：</span>
                {ENV_COLOR_PRESETS.map((p) => (
                  <button
                    key={p.code}
                    onClick={() =>
                      setEnvEdit((prev) => ({
                        ...prev,
                        name: `${p.label}环境`,
                        code: p.code,
                        env_type: p.type,
                        color: p.color,
                        protected: p.code === "prod",
                        require_confirm: p.code === "prod",
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-slate-700 px-2.5 py-0.5 hover:bg-slate-800 cursor-pointer"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: p.color }}
                    />
                    {p.label}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-muted">环境名称 *</label>
                <input
                  value={envEdit.name || ""}
                  onChange={(e) => setEnvEdit({ ...envEdit, name: e.target.value })}
                  placeholder="例如：生产环境 / 华东现场"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">环境代码 (code) *</label>
                <input
                  value={envEdit.code || ""}
                  onChange={(e) => setEnvEdit({ ...envEdit, code: e.target.value })}
                  placeholder="test / staging / prod"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">远端部署根目录</label>
                <input
                  value={envEdit.deploy_root || ""}
                  onChange={(e) => setEnvEdit({ ...envEdit, deploy_root: e.target.value })}
                  placeholder="/opt/apps"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-muted">网关端口</label>
                  <input
                    type="number"
                    value={envEdit.gateway_port ?? 80}
                    onChange={(e) =>
                      setEnvEdit({ ...envEdit, gateway_port: Number(e.target.value) || 80 })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-muted">标识色</label>
                  <input
                    type="color"
                    value={envEdit.color || "#10b981"}
                    onChange={(e) => setEnvEdit({ ...envEdit, color: e.target.value })}
                    className="h-8 w-full rounded-lg border border-slate-700 bg-slate-900 p-0.5 cursor-pointer"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(envEdit.protected)}
                  onChange={(e) =>
                    setEnvEdit({
                      ...envEdit,
                      protected: e.target.checked,
                      require_confirm: e.target.checked || envEdit.require_confirm,
                    })
                  }
                />
                标记为受保护环境（发布前需输入环境名称二次确认）
              </label>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="text-muted">绑定主机（留空表示允许选择任意主机）</div>
              {servers.length === 0 ? (
                <div className="text-[11px] text-muted">暂无服务器，可稍后在「远程连接」中添加。</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {servers.map((srv) => {
                    const list = envEdit.server_ids || [];
                    const checked = list.includes(srv.id);
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() => {
                          const next = checked
                            ? list.filter((id) => id !== srv.id)
                            : [...list, srv.id];
                          setEnvEdit({ ...envEdit, server_ids: next });
                        }}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] cursor-pointer ${
                          checked
                            ? "border-sky-500 bg-sky-500/20 text-sky-200"
                            : "border-slate-700 text-muted hover:text-slate-200"
                        }`}
                      >
                        {srv.name} ({srv.host})
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-1 text-xs">
              <label className="block text-muted">
                环境专属变量（每行 KEY=VALUE，步骤中用 {"{{env.KEY}}"} 引用）
              </label>
              <textarea
                rows={4}
                value={envVarsText}
                onChange={(e) => setEnvVarsText(e.target.value)}
                placeholder={"APP_SERVICE=my-api\nKEEP_RELEASES=5"}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 font-mono text-xs"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setEnvModal(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={saveEnv}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
              >
                保存环境
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Service Add/Edit Modal */}
      {svcModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          onClick={() => setSvcModal(false)}
        >
          <div
            className="surface-card max-h-[90vh] w-full max-w-xl overflow-auto rounded-2xl border p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {svcIsEdit ? "编辑服务定义" : "新增服务定义"}
              </h3>
              <button
                onClick={() => setSvcModal(false)}
                className="rounded-lg p-1 text-muted hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-muted">服务 ID *</label>
                <input
                  disabled={svcIsEdit}
                  value={svcEdit.id || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, id: e.target.value })}
                  placeholder="my-api-server"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono disabled:opacity-60"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">服务名称 *</label>
                <input
                  value={svcEdit.name || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, name: e.target.value })}
                  placeholder="核心 API 服务"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">分类</label>
                <select
                  value={svcEdit.category || "backend"}
                  onChange={(e) => setSvcEdit({ ...svcEdit, category: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5"
                >
                  <option value="backend">后端服务</option>
                  <option value="frontend">前端站点</option>
                  <option value="custom">自定义</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-muted">类型</label>
                <select
                  value={svcEdit.type || "java-jar"}
                  onChange={(e) => setSvcEdit({ ...svcEdit, type: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5"
                >
                  <option value="java-jar">java-jar</option>
                  <option value="quarkus-fast-jar">quarkus-fast-jar</option>
                  <option value="frontend-dist">frontend-dist</option>
                  <option value="custom">custom</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-muted">代码子目录</label>
                <input
                  value={svcEdit.repo_dir || "."}
                  onChange={(e) => setSvcEdit({ ...svcEdit, repo_dir: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">产物目录 / 文件</label>
                <input
                  value={
                    svcEdit.category === "frontend"
                      ? svcEdit.artifact_dir || ""
                      : svcEdit.artifact_file || ""
                  }
                  onChange={(e) =>
                    svcEdit.category === "frontend"
                      ? setSvcEdit({ ...svcEdit, artifact_dir: e.target.value })
                      : setSvcEdit({ ...svcEdit, artifact_file: e.target.value })
                  }
                  placeholder={svcEdit.category === "frontend" ? "dist" : "target/app.jar"}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-muted">本地构建命令</label>
                <input
                  value={svcEdit.build_cmd || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, build_cmd: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">监听端口</label>
                <input
                  type="number"
                  value={svcEdit.port ?? ""}
                  onChange={(e) =>
                    setSvcEdit({
                      ...svcEdit,
                      port: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-muted">systemd 服务名</label>
                <input
                  value={svcEdit.service_name || ""}
                  onChange={(e) => setSvcEdit({ ...svcEdit, service_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setSvcModal(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs hover:bg-slate-800 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={saveService}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
              >
                保存服务
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
