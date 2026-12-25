import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
} from "react";
import {
  Bot,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileCode2,
  Folder,
  FolderPlus,
  Home,
  Layers,
  LogOut,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  Save,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AgyChatPanel } from "../components/AgyChatPanel";
import type { AgyQuotaUsage } from "../components/AgyQuota";
import { ProjectSidebar } from "../components/ProjectSidebar";
import { applyParamsToUrl } from "../components/rest/curl";
import {
  exportPostmanCollection,
  exportPostmanEnvironment,
  interpolateVariables,
  parsePostmanJson,
} from "../components/rest/postman";
import { runRestScript } from "../components/rest/scriptRunner";
import { RestRequestEditor } from "../components/rest/RestRequestEditor";
import { SidebarSplitter, clamp } from "../components/SidebarSplitter";
import type { ChatCodexProfile } from "../components/UnifiedModelMenu";
import {
  WorkspaceConfirm,
  type ConfirmAction,
} from "../components/WorkspaceConfirm";
import {
  REST_API_DRAG_MIME,
  type KeyValueItem,
  type RestApiDragPayload,
  type RestAuthConfig,
  type RestCollection,
  type RestEnvironment,
  type RestHistoryItem,
  type RestOpenTab,
  type RestRequest,
  type RestResponse,
} from "../components/rest/types";
import { api } from "../lib/api";
import type { AuthUser, Project } from "../lib/types";

interface RestPageProps {
  user: AuthUser;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onLogout: () => void;
}

interface RestEnvTab {
  tabId: string;
  envId: string | null;
  name: string;
  variables: KeyValueItem[];
  dirty: boolean;
  saving: boolean;
  filter: string;
}

const HOME_TAB_ID = "home";

function makeBlankTab(initial?: Partial<RestOpenTab>): RestOpenTab {
  return {
    tabId: `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    savedId: null,
    collectionId: null,
    name: "Untitled Request",
    method: "GET",
    url: "",
    params: [],
    headers: [],
    auth: { type: "none" },
    bodyType: "none",
    bodyContent: "",
    preScript: "",
    postScript: "",
    dirty: false,
    sending: false,
    error: "",
    response: null,
    scriptResult: null,
    ...initial,
  };
}

const minRestSidebarWidth = 200;
const maxRestSidebarWidth = () =>
  Math.max(280, Math.min(560, Math.floor(window.innerWidth * 0.45)));
const minRestAiWidth = 320;
const maxRestAiWidth = () =>
  Math.max(400, Math.min(760, Math.floor(window.innerWidth * 0.58)));

export function RestPage({
  user,
  theme,
  onToggleTheme,
  onLogout,
}: RestPageProps) {
  const canChat = user.role === "admin" || user.permissions?.chat !== false;
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const v = Number(localStorage.getItem("agy-rest-sidebar-width") ?? 268);
    return clamp(
      Number.isFinite(v) ? Math.round(v) : 268,
      minRestSidebarWidth,
      560,
    );
  });
  const [sidebarWidthLimit, setSidebarWidthLimit] =
    useState(maxRestSidebarWidth);
  const [aiOpen, setAiOpen] = useState(() => canChat);
  const [aiTab, setAiTab] = useState<"chat" | "files" | "environments">(() =>
    canChat ? "chat" : "environments",
  );
  const [aiWidth, setAiWidth] = useState(() => {
    const v = Number(localStorage.getItem("agy-rest-ai-width") ?? 420);
    return clamp(Number.isFinite(v) ? Math.round(v) : 420, minRestAiWidth, 760);
  });
  const [aiWidthLimit, setAiWidthLimit] = useState(maxRestAiWidth);
  const [aiProject, setAiProject] = useState<Project | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiSessionId, setAiSessionId] = useState("");
  const [aiHistoryOpen, setAiHistoryOpen] = useState(false);
  const [aiHistoryTarget, setAiHistoryTarget] = useState<HTMLElement | null>(
    null,
  );
  const [aiFilesRevision, setAiFilesRevision] = useState(0);
  const [codexProfiles, setCodexProfiles] = useState<
    ChatCodexProfile[] | undefined
  >(undefined);
  const [aiQuotaUsage, setAiQuotaUsage] = useState<AgyQuotaUsage | undefined>(
    undefined,
  );
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const [scriptFile, setScriptFile] = useState<{
    path: string;
    content: string;
    savedContent: string;
    saving: boolean;
  } | null>(null);

  useEffect(() => {
    const onResize = () => {
      setSidebarWidthLimit(maxRestSidebarWidth());
      setAiWidthLimit(maxRestAiWidth());
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(
    () => localStorage.setItem("agy-rest-sidebar-width", String(sidebarWidth)),
    [sidebarWidth],
  );
  useEffect(
    () => localStorage.setItem("agy-rest-ai-width", String(aiWidth)),
    [aiWidth],
  );

  const loadAiWorkspace = useCallback(async () => {
    setAiLoading(true);
    setAiError("");
    try {
      const res = await api<{ project: Project }>("/api/rest/ai-workspace", {
        cache: "no-store",
      });
      setAiProject(res.project);
      api<{ profiles?: ChatCodexProfile[] }>("/api/codex/profiles", {
        cache: "no-store",
      })
        .then((p) => {
          if (Array.isArray(p.profiles)) setCodexProfiles(p.profiles);
        })
        .catch(() => {});
    } catch (err) {
      setAiError(
        err instanceof Error
          ? err.message
          : "Could not open AI scripts workspace.",
      );
    } finally {
      setAiLoading(false);
    }
  }, []);

  useEffect(() => {
    if (
      canChat &&
      aiOpen &&
      (aiTab === "chat" || aiTab === "files") &&
      !aiProject &&
      !aiLoading &&
      !aiError
    ) {
      void loadAiWorkspace();
    }
  }, [canChat, aiOpen, aiTab, aiProject, aiLoading, aiError, loadAiWorkspace]);

  async function openScriptFile(filePath: string) {
    if (!aiProject) return;
    try {
      const data = await api<{ path: string; content: string }>(
        `/api/projects/${encodeURIComponent(aiProject.id)}/file?path=${encodeURIComponent(filePath)}`,
      );
      setScriptFile({
        path: data.path,
        content: data.content,
        savedContent: data.content,
        saving: false,
      });
    } catch {
      // Ignore unreadable files
    }
  }

  async function saveScriptFile() {
    if (
      !aiProject ||
      !scriptFile ||
      scriptFile.saving ||
      scriptFile.content === scriptFile.savedContent
    )
      return;
    setScriptFile((prev) => (prev ? { ...prev, saving: true } : prev));
    try {
      await api(`/api/projects/${encodeURIComponent(aiProject.id)}/file`, {
        method: "PUT",
        body: JSON.stringify({
          path: scriptFile.path,
          content: scriptFile.content,
        }),
      });
      setScriptFile((prev) =>
        prev ? { ...prev, savedContent: prev.content, saving: false } : prev,
      );
      setAiFilesRevision((v) => v + 1);
    } catch {
      setScriptFile((prev) => (prev ? { ...prev, saving: false } : prev));
    }
  }

  const [collections, setCollections] = useState<RestCollection[]>([]);
  const [requests, setRequests] = useState<RestRequest[]>([]);
  const [history, setHistory] = useState<RestHistoryItem[]>([]);
  const [environments, setEnvironments] = useState<RestEnvironment[]>([]);
  const [activeEnvId, setActiveEnvId] = useState<string>("");
  const [sidebarMode, setSidebarMode] = useState<
    "collections" | "environments" | "history"
  >("collections");
  const [filterText, setFilterText] = useState("");
  const [collapsedCols, setCollapsedCols] = useState<Record<string, boolean>>(
    {},
  );
  const [selectMode, setSelectMode] = useState(false);
  const [selectedColIds, setSelectedColIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedReqIds, setSelectedReqIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedHistIds, setSelectedHistIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [bulkDeleting, setBulkDeleting] = useState(false);

  const [tabs, setTabs] = useState<RestOpenTab[]>([]);
  const [envTabs, setEnvTabs] = useState<RestEnvTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>(HOME_TAB_ID);
  const [homeMethod, setHomeMethod] = useState<RestOpenTab["method"]>("GET");

  const [saveModalTabId, setSaveModalTabId] = useState<string | null>(null);
  const [saveName, setSaveName] = useState("");
  const [saveColId, setSaveColId] = useState<string>("");

  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState("");
  const [importError, setImportError] = useState("");
  const [importing, setImporting] = useState(false);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  const [quickEnvVars, setQuickEnvVars] = useState<KeyValueItem[]>([]);
  const [quickEnvDirty, setQuickEnvDirty] = useState(false);
  const [quickEnvSaving, setQuickEnvSaving] = useState(false);

  const activeEnv = environments.find((e) => e.id === activeEnvId) ?? null;

  useEffect(() => {
    if (activeEnv) {
      setQuickEnvVars(
        activeEnv.variables.length > 0
          ? activeEnv.variables.map((v) => ({ ...v }))
          : [{ key: "", value: "", enabled: true }],
      );
    } else {
      setQuickEnvVars([]);
    }
    setQuickEnvDirty(false);
  }, [activeEnvId, environments]);

  const deviceStateHydratedRef = useRef(false);
  const lastSavedStateJsonRef = useRef("");

  const loadWorkspace = useCallback(async () => {
    const res = await api<{
      collections: RestCollection[];
      requests: RestRequest[];
      history: RestHistoryItem[];
      environments: RestEnvironment[];
      deviceState?: {
        activeEnvId: string;
        activeTabId: string;
        tabs: Array<
          Omit<RestOpenTab, "sending" | "error" | "response" | "scriptResult">
        >;
        envTabs: Array<Omit<RestEnvTab, "saving" | "filter">>;
        updatedAt: number;
      } | null;
    }>("/api/rest/workspace", { cache: "no-store" });
    setCollections(res.collections);
    setRequests(res.requests);
    setHistory(res.history);
    const nextEnvs = res.environments ?? [];
    setEnvironments(nextEnvs);
    if (!deviceStateHydratedRef.current) {
      deviceStateHydratedRef.current = true;
      const ds = res.deviceState;
      if (ds) {
        const nextActiveEnvId = nextEnvs.some((e) => e.id === ds.activeEnvId)
          ? ds.activeEnvId
          : "";
        const restoredTabs: RestOpenTab[] = (ds.tabs ?? []).map((t) => ({
          ...t,
          sending: false,
          error: "",
          response: null,
          scriptResult: null,
        }));
        const restoredEnvTabs: RestEnvTab[] = (ds.envTabs ?? [])
          .filter((et) => !et.envId || nextEnvs.some((e) => e.id === et.envId))
          .map((et) => ({
            ...et,
            saving: false,
            filter: "",
          }));
        const tabExists =
          ds.activeTabId === HOME_TAB_ID ||
          restoredTabs.some((t) => t.tabId === ds.activeTabId) ||
          restoredEnvTabs.some((et) => et.tabId === ds.activeTabId);
        const nextActiveTabId = tabExists ? ds.activeTabId : HOME_TAB_ID;
        lastSavedStateJsonRef.current = JSON.stringify({
          activeEnvId: nextActiveEnvId,
          activeTabId: nextActiveTabId,
          tabs: restoredTabs.slice(0, 30).map((t) => ({
            tabId: t.tabId,
            savedId: t.savedId,
            collectionId: t.collectionId,
            name: t.name,
            method: t.method,
            url: t.url,
            params: t.params,
            headers: t.headers,
            auth: t.auth,
            bodyType: t.bodyType,
            bodyContent: t.bodyContent,
            preScript: t.preScript,
            postScript: t.postScript,
            dirty: t.dirty,
          })),
          envTabs: restoredEnvTabs.slice(0, 20).map((et) => ({
            tabId: et.tabId,
            envId: et.envId,
            name: et.name,
            variables: et.variables,
            dirty: et.dirty,
          })),
        });
        setActiveEnvId(nextActiveEnvId);
        setTabs(restoredTabs);
        setEnvTabs(restoredEnvTabs);
        setActiveTabId(nextActiveTabId);
        return;
      }
    }
    setEnvTabs((prev) =>
      prev.map((et) => {
        if (et.dirty || !et.envId) return et;
        const fresh = nextEnvs.find((e) => e.id === et.envId);
        if (!fresh) return et;
        return {
          ...et,
          name: fresh.name,
          variables: fresh.variables.length
            ? fresh.variables.map((v) => ({ ...v }))
            : [{ key: "", value: "", enabled: true }],
        };
      }),
    );
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (!deviceStateHydratedRef.current) return;
    const payload = {
      activeEnvId,
      activeTabId,
      tabs: tabs.slice(0, 30).map((t) => ({
        tabId: t.tabId,
        savedId: t.savedId,
        collectionId: t.collectionId,
        name: t.name,
        method: t.method,
        url: t.url,
        params: t.params,
        headers: t.headers,
        auth: t.auth,
        bodyType: t.bodyType,
        bodyContent: t.bodyContent,
        preScript: t.preScript,
        postScript: t.postScript,
        dirty: t.dirty,
      })),
      envTabs: envTabs.slice(0, 20).map((et) => ({
        tabId: et.tabId,
        envId: et.envId,
        name: et.name,
        variables: et.variables,
        dirty: et.dirty,
      })),
    };
    const serialized = JSON.stringify(payload);
    if (serialized === lastSavedStateJsonRef.current) return;
    const timer = window.setTimeout(() => {
      lastSavedStateJsonRef.current = serialized;
      void api("/api/rest/device-state", {
        method: "PUT",
        body: serialized,
      }).catch(() => {});
    }, 300);
    return () => window.clearTimeout(timer);
  }, [activeEnvId, activeTabId, tabs, envTabs]);

  const activeEnvTab = envTabs.find((t) => t.tabId === activeTabId) ?? null;
  const activeTab = tabs.find((t) => t.tabId === activeTabId) ?? null;
  const isHomeActive =
    activeTabId === HOME_TAB_ID || (!activeTab && !activeEnvTab);

  useEffect(() => {
    document.title = activeEnvTab
      ? `${activeEnvTab.name || "New Environment"} · Env · API`
      : activeTab
        ? `${activeTab.name} · API`
        : "Home · API Client · AGY Control";
  }, [activeEnvTab, activeTab]);

  function updateTab(tabId: string, patch: Partial<RestOpenTab>) {
    setTabs((prev) =>
      prev.map((t) =>
        t.tabId === tabId
          ? {
              ...t,
              ...patch,
              dirty:
                patch.dirty !== undefined
                  ? patch.dirty
                  : patch.sending !== undefined ||
                      patch.response !== undefined ||
                      patch.error !== undefined
                    ? t.dirty
                    : true,
            }
          : t,
      ),
    );
  }

  function openNewTab() {
    const blank = makeBlankTab();
    setTabs((prev) => [...prev, blank]);
    setActiveTabId(blank.tabId);
  }

  function promoteHomeToRequest(
    url: string,
    method: RestOpenTab["method"] = homeMethod,
  ) {
    const tab = makeBlankTab({
      method,
      url,
      dirty: Boolean(url.trim()),
    });
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(tab.tabId);
    setHomeMethod("GET");
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLInputElement>(
        ".rest-editor:not([hidden]) .rest-url-input",
      );
      if (input) {
        input.focus();
        input.setSelectionRange(url.length, url.length);
      }
    });
  }

  function openEnvTab(env?: RestEnvironment) {
    if (env) {
      const existing = envTabs.find((t) => t.envId === env.id);
      if (existing) {
        setActiveTabId(existing.tabId);
        return;
      }
    }
    const newTab: RestEnvTab = {
      tabId: `env-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      envId: env?.id ?? null,
      name: env?.name ?? "",
      variables: env?.variables?.length
        ? env.variables.map((v) => ({ ...v }))
        : [{ key: "baseUrl", value: "https://api.example.com", enabled: true }],
      dirty: !env,
      saving: false,
      filter: "",
    };
    setEnvTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.tabId);
  }

  function updateEnvTab(tabId: string, patch: Partial<RestEnvTab>) {
    setEnvTabs((prev) =>
      prev.map((t) =>
        t.tabId === tabId
          ? {
              ...t,
              ...patch,
              dirty:
                patch.dirty !== undefined
                  ? patch.dirty
                  : patch.name !== undefined || patch.variables !== undefined
                    ? true
                    : t.dirty,
            }
          : t,
      ),
    );
  }

  function closeEnvTab(tabId: string) {
    setEnvTabs((prev) => {
      const idx = prev.findIndex((t) => t.tabId === tabId);
      const next = prev.filter((t) => t.tabId !== tabId);
      if (activeTabId === tabId) {
        const fallback = next[idx] ?? next[idx - 1];
        setActiveTabId(
          fallback?.tabId ?? tabs[tabs.length - 1]?.tabId ?? HOME_TAB_ID,
        );
      }
      return next;
    });
  }

  async function saveEnvTab(tabId: string) {
    const target = envTabs.find((t) => t.tabId === tabId);
    if (!target || !target.name.trim() || target.saving) return;
    updateEnvTab(tabId, { saving: true, dirty: target.dirty });
    try {
      const cleanVars = target.variables.filter((v) => v.key.trim().length > 0);
      if (target.envId) {
        await api(
          `/api/rest/environments/${encodeURIComponent(target.envId)}`,
          {
            method: "PUT",
            body: JSON.stringify({
              name: target.name.trim(),
              variables: cleanVars,
            }),
          },
        );
        updateEnvTab(tabId, { saving: false, dirty: false });
      } else {
        const res = await api<{ environment: RestEnvironment }>(
          "/api/rest/environments",
          {
            method: "POST",
            body: JSON.stringify({
              name: target.name.trim(),
              variables: cleanVars,
            }),
          },
        );
        setActiveEnvId(res.environment.id);
        updateEnvTab(tabId, {
          envId: res.environment.id,
          saving: false,
          dirty: false,
        });
      }
      await loadWorkspace();
    } catch {
      updateEnvTab(tabId, { saving: false, dirty: target.dirty });
    }
  }

  function openSavedRequest(req: RestRequest) {
    const existing = tabs.find((t) => t.savedId === req.id);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    const next: RestOpenTab = {
      tabId: `req-${req.id}`,
      savedId: req.id,
      collectionId: req.collectionId,
      name: req.name,
      method: req.method,
      url: applyParamsToUrl(req.url, req.params),
      params: req.params,
      headers: req.headers,
      auth: req.auth,
      bodyType: req.bodyType,
      bodyContent: req.bodyContent,
      preScript: req.preScript ?? "",
      postScript: req.postScript ?? "",
      dirty: false,
      sending: false,
      error: "",
      response: null,
      scriptResult: null,
    };
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.tabId);
  }

  function openHistoryItem(item: RestHistoryItem) {
    const targetTabId = `hist-${item.id}`;
    const existing = tabs.find((t) => t.tabId === targetTabId);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    const next: RestOpenTab = {
      tabId: targetTabId,
      savedId: null,
      collectionId: null,
      name:
        item.url.replace(/^https?:\/\//i, "").slice(0, 32) || "History Request",
      method: item.request.method,
      url: applyParamsToUrl(item.request.url, item.request.params),
      params: item.request.params,
      headers: item.request.headers,
      auth: item.request.auth,
      bodyType: item.request.bodyType,
      bodyContent: item.request.bodyContent,
      preScript: item.request.preScript ?? "",
      postScript: item.request.postScript ?? "",
      dirty: true,
      sending: false,
      error: "",
      response: null,
      scriptResult: null,
    };
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.tabId);
  }

  function closeTab(tabId: string) {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.tabId === tabId);
      const next = prev.filter((t) => t.tabId !== tabId);
      if (activeTabId === tabId) {
        const fallback = next[idx] ?? next[idx - 1];
        setActiveTabId(fallback?.tabId ?? envTabs[0]?.tabId ?? HOME_TAB_ID);
      }
      return next;
    });
  }

  async function persistEnvChanges(
    currentEnv: RestEnvironment | undefined,
    updatedMap: Map<string, string>,
    hadChanges: boolean,
  ) {
    if (!hadChanges) return;
    const prevVars = currentEnv?.variables ?? [];
    const nextVars: KeyValueItem[] = [];
    const handledKeys = new Set<string>();

    for (const v of prevVars) {
      const k = v.key.trim();
      if (!v.enabled || !k) {
        nextVars.push(v);
        continue;
      }
      handledKeys.add(k);
      if (updatedMap.has(k)) {
        nextVars.push({ ...v, value: updatedMap.get(k)! });
      }
    }
    for (const [k, val] of updatedMap) {
      if (!handledKeys.has(k)) {
        nextVars.push({ key: k, value: val, enabled: true });
      }
    }

    if (currentEnv) {
      const res = await api<{ environment: RestEnvironment }>(
        `/api/rest/environments/${encodeURIComponent(currentEnv.id)}`,
        {
          method: "PUT",
          body: JSON.stringify({ name: currentEnv.name, variables: nextVars }),
        },
      );
      setEnvironments((prev) =>
        prev.map((e) => (e.id === res.environment.id ? res.environment : e)),
      );
    } else {
      const res = await api<{ environment: RestEnvironment }>(
        "/api/rest/environments",
        {
          method: "POST",
          body: JSON.stringify({ name: "Default", variables: nextVars }),
        },
      );
      setEnvironments((prev) => [...prev, res.environment]);
      setActiveEnvId(res.environment.id);
    }
  }

  async function sendTab(tabId: string) {
    const tab = tabs.find((t) => t.tabId === tabId);
    if (!tab || !tab.url.trim() || tab.sending) return;
    const activeEnv = environments.find((e) => e.id === activeEnvId);
    const envMap = new Map<string, string>();
    for (const v of activeEnv?.variables ?? []) {
      if (v.enabled && v.key.trim()) envMap.set(v.key.trim(), v.value);
    }

    updateTab(tabId, { sending: true, error: "", scriptResult: null });

    const preResult = runRestScript("pre", tab.preScript ?? "", {
      env: envMap,
      request: {
        method: tab.method,
        url: tab.url,
        headers: tab.headers,
        bodyContent: tab.bodyContent,
      },
    });

    if (preResult.envChanges.length > 0) {
      await persistEnvChanges(activeEnv, envMap, true).catch(() => {});
    }

    const effectiveVars: KeyValueItem[] = [...envMap.entries()].map(
      ([key, value]) => ({
        key,
        value,
        enabled: true,
      }),
    );
    const sub = (s: string) => interpolateVariables(s, effectiveVars);
    const resolvedAuth: RestAuthConfig =
      tab.auth.type === "bearer"
        ? { type: "bearer", token: sub(tab.auth.token) }
        : tab.auth.type === "basic"
          ? {
              type: "basic",
              username: sub(tab.auth.username),
              password: sub(tab.auth.password),
            }
          : tab.auth.type === "apikey"
            ? {
                type: "apikey",
                key: sub(tab.auth.key),
                value: sub(tab.auth.value),
                addTo: tab.auth.addTo,
              }
            : { type: "none" };

    try {
      const res = await api<RestResponse>("/api/rest/send", {
        method: "POST",
        body: JSON.stringify({
          method: tab.method,
          url: sub(tab.url),
          params: [],
          headers: tab.headers.map((h) => ({
            ...h,
            key: sub(h.key),
            value: sub(h.value),
          })),
          auth: resolvedAuth,
          bodyType: tab.bodyType,
          bodyContent: sub(tab.bodyContent),
        }),
      });

      const postResult = runRestScript("post", tab.postScript ?? "", {
        env: envMap,
        request: {
          method: tab.method,
          url: sub(tab.url),
          headers: tab.headers,
          bodyContent: sub(tab.bodyContent),
        },
        response: res,
      });

      if (postResult.envChanges.length > 0) {
        await persistEnvChanges(activeEnv, envMap, true).catch(() => {});
      }

      const combinedScript =
        preResult.tests.length ||
        preResult.logs.length ||
        preResult.envChanges.length ||
        preResult.error ||
        postResult.tests.length ||
        postResult.logs.length ||
        postResult.envChanges.length ||
        postResult.error
          ? {
              tests: [...preResult.tests, ...postResult.tests],
              logs: [...preResult.logs, ...postResult.logs],
              envChanges: [...preResult.envChanges, ...postResult.envChanges],
              error: preResult.error || postResult.error,
            }
          : null;

      updateTab(tabId, {
        sending: false,
        response: res,
        scriptResult: combinedScript,
      });
      if (res.historyItem) {
        setHistory((prev) => [res.historyItem!, ...prev].slice(0, 50));
      }
    } catch (err) {
      updateTab(tabId, {
        sending: false,
        error: err instanceof Error ? err.message : "Request failed",
        scriptResult:
          preResult.tests.length ||
          preResult.logs.length ||
          preResult.envChanges.length ||
          preResult.error
            ? preResult
            : null,
      });
    }
  }

  async function handleSaveTab(tabId: string) {
    const tab = tabs.find((t) => t.tabId === tabId);
    if (!tab) return;
    if (!tab.savedId) {
      setSaveModalTabId(tabId);
      setSaveName(
        tab.name === "Untitled Request" && tab.url
          ? tab.url.replace(/^https?:\/\//i, "").slice(0, 40)
          : tab.name,
      );
      setSaveColId(tab.collectionId ?? "");
      return;
    }
    const res = await api<{ request: RestRequest }>(
      `/api/rest/requests/${encodeURIComponent(tab.savedId)}`,
      {
        method: "PUT",
        body: JSON.stringify({
          collectionId: tab.collectionId,
          name: tab.name,
          method: tab.method,
          url: tab.url,
          params: tab.params,
          headers: tab.headers,
          auth: tab.auth,
          bodyType: tab.bodyType,
          bodyContent: tab.bodyContent,
          preScript: tab.preScript ?? "",
          postScript: tab.postScript ?? "",
        }),
      },
    );
    updateTab(tabId, { dirty: false, name: res.request.name });
    await loadWorkspace();
  }

  async function confirmSaveModal() {
    if (!saveModalTabId || !saveName.trim()) return;
    const tab = tabs.find((t) => t.tabId === saveModalTabId);
    if (!tab) return;
    const res = await api<{ request: RestRequest }>("/api/rest/requests", {
      method: "POST",
      body: JSON.stringify({
        collectionId: saveColId || null,
        name: saveName.trim(),
        method: tab.method,
        url: tab.url,
        params: tab.params,
        headers: tab.headers,
        auth: tab.auth,
        bodyType: tab.bodyType,
        bodyContent: tab.bodyContent,
        preScript: tab.preScript ?? "",
        postScript: tab.postScript ?? "",
      }),
    });
    updateTab(saveModalTabId, {
      savedId: res.request.id,
      collectionId: res.request.collectionId,
      name: res.request.name,
      dirty: false,
    });
    setSaveModalTabId(null);
    await loadWorkspace();
  }

  async function createCollection(parentId: string | null = null) {
    const name = window.prompt(
      parentId ? "Subfolder name:" : "Collection name:",
    );
    if (!name?.trim()) return;
    await api("/api/rest/collections", {
      method: "POST",
      body: JSON.stringify({ name: name.trim(), colorToken: "c7", parentId }),
    });
    if (parentId) {
      setCollapsedCols((prev) => ({ ...prev, [parentId]: false }));
    }
    await loadWorkspace();
  }

  async function renameCollection(col: RestCollection) {
    const nextName = window.prompt("Rename collection:", col.name);
    if (!nextName?.trim() || nextName.trim() === col.name) return;
    await api(`/api/rest/collections/${encodeURIComponent(col.id)}`, {
      method: "PUT",
      body: JSON.stringify({
        name: nextName.trim(),
        colorToken: col.colorToken,
      }),
    });
    await loadWorkspace();
  }

  async function deleteCollection(col: RestCollection) {
    if (
      !window.confirm(
        `Delete collection "${col.name}"? Requests inside will become uncategorized.`,
      )
    )
      return;
    await api(`/api/rest/collections/${encodeURIComponent(col.id)}`, {
      method: "DELETE",
    });
    await loadWorkspace();
  }

  async function renameRequest(req: RestRequest) {
    const nextName = window.prompt("Rename request:", req.name);
    if (!nextName?.trim() || nextName.trim() === req.name) return;
    await api(`/api/rest/requests/${encodeURIComponent(req.id)}`, {
      method: "PUT",
      body: JSON.stringify({
        collectionId: req.collectionId,
        name: nextName.trim(),
        method: req.method,
        url: req.url,
        params: req.params,
        headers: req.headers,
        auth: req.auth,
        bodyType: req.bodyType,
        bodyContent: req.bodyContent,
        preScript: req.preScript ?? "",
        postScript: req.postScript ?? "",
      }),
    });
    setTabs((prev) =>
      prev.map((t) =>
        t.savedId === req.id ? { ...t, name: nextName.trim() } : t,
      ),
    );
    await loadWorkspace();
  }

  async function duplicateRequest(req: RestRequest) {
    await api(`/api/rest/requests/${encodeURIComponent(req.id)}/duplicate`, {
      method: "POST",
    });
    await loadWorkspace();
  }

  async function deleteRequest(req: RestRequest) {
    if (!window.confirm(`Delete request "${req.name}"?`)) return;
    await api(`/api/rest/requests/${encodeURIComponent(req.id)}`, {
      method: "DELETE",
    });
    await loadWorkspace();
  }

  async function clearAllHistory() {
    await api("/api/rest/history", { method: "DELETE" });
    setHistory([]);
  }

  async function handleImportPostman() {
    if (!importJson.trim() || importing) return;
    setImporting(true);
    setImportError("");
    try {
      const parsed = parsePostmanJson(importJson);
      if (parsed.kind === "environment") {
        const res = await api<{ environment: RestEnvironment }>(
          "/api/rest/environments",
          {
            method: "POST",
            body: JSON.stringify({
              name: parsed.name,
              variables: parsed.variables,
            }),
          },
        );
        setActiveEnvId(res.environment.id);
      } else {
        await api("/api/rest/collections/import", {
          method: "POST",
          body: JSON.stringify({
            name: parsed.name,
            colorToken: "c7",
            requests: parsed.requests,
            folders: parsed.folders,
          }),
        });
        if (parsed.variables.length > 0) {
          const envRes = await api<{ environment: RestEnvironment }>(
            "/api/rest/environments",
            {
              method: "POST",
              body: JSON.stringify({
                name: `${parsed.name} Vars`,
                variables: parsed.variables,
              }),
            },
          );
          setActiveEnvId(envRes.environment.id);
        }
      }
      setImportOpen(false);
      setImportJson("");
      await loadWorkspace();
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Could not import Postman JSON.",
      );
    } finally {
      setImporting(false);
    }
  }

  function handleExportCollection(col: RestCollection) {
    const json = exportPostmanCollection(col, requests, collections);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${col.name.replace(/[^a-z0-9_-]+/gi, "_")}.postman_collection.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function saveQuickEnvVars() {
    if (!activeEnv || quickEnvSaving) return;
    setQuickEnvSaving(true);
    try {
      const cleanVars = quickEnvVars.filter((v) => v.key.trim().length > 0);
      await api(`/api/rest/environments/${encodeURIComponent(activeEnv.id)}`, {
        method: "PUT",
        body: JSON.stringify({ name: activeEnv.name, variables: cleanVars }),
      });
      setQuickEnvDirty(false);
      await loadWorkspace();
    } finally {
      setQuickEnvSaving(false);
    }
  }

  async function duplicateEnvironment(env: RestEnvironment) {
    const res = await api<{ environment: RestEnvironment }>(
      "/api/rest/environments",
      {
        method: "POST",
        body: JSON.stringify({
          name: `${env.name} (Copy)`,
          variables: env.variables,
        }),
      },
    );
    setActiveEnvId(res.environment.id);
    await loadWorkspace();
  }

  function handleExportEnvironment(env: RestEnvironment) {
    const json = exportPostmanEnvironment(env);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${env.name.replace(/[^a-z0-9_-]+/gi, "_")}.postman_environment.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function deleteEnvironment(id: string) {
    if (!window.confirm("Delete this environment?")) return;
    await api(`/api/rest/environments/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (activeEnvId === id) setActiveEnvId("");
    setEnvTabs((prev) => {
      const closedActive = prev.some(
        (t) => t.envId === id && t.tabId === activeTabId,
      );
      const next = prev.filter((t) => t.envId !== id);
      if (closedActive) {
        setActiveTabId(next[0]?.tabId ?? tabs[0]?.tabId ?? HOME_TAB_ID);
      }
      return next;
    });
    await loadWorkspace();
  }

  const term = filterText.trim().toLowerCase();
  const filteredEnvironments = environments.filter(
    (e) =>
      !term ||
      e.name.toLowerCase().includes(term) ||
      e.variables.some(
        (v) =>
          v.key.toLowerCase().includes(term) ||
          v.value.toLowerCase().includes(term),
      ),
  );
  const filteredRequests = requests.filter(
    (r) =>
      !term ||
      r.name.toLowerCase().includes(term) ||
      r.url.toLowerCase().includes(term) ||
      r.method.toLowerCase().includes(term),
  );
  const filteredHistory = history.filter(
    (h) =>
      !term ||
      h.url.toLowerCase().includes(term) ||
      h.method.toLowerCase().includes(term),
  );

  const colIdSet = new Set(collections.map((c) => c.id));
  const childrenByParent = new Map<string, RestCollection[]>();
  for (const col of collections) {
    const pid = col.parentId && colIdSet.has(col.parentId) ? col.parentId : "";
    const list = childrenByParent.get(pid) ?? [];
    list.push(col);
    childrenByParent.set(pid, list);
  }

  function getDescendantCollectionIds(rootId: string): string[] {
    const out: string[] = [];
    const stack = [rootId];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      out.push(cur);
      for (const child of childrenByParent.get(cur) ?? []) {
        stack.push(child.id);
      }
    }
    return out;
  }

  function collectionMatchesFilter(col: RestCollection): boolean {
    if (!term) return true;
    if (col.name.toLowerCase().includes(term)) return true;
    if (filteredRequests.some((r) => r.collectionId === col.id)) return true;
    return (childrenByParent.get(col.id) ?? []).some((child) =>
      collectionMatchesFilter(child),
    );
  }

  const rootCollections = (childrenByParent.get("") ?? []).filter(
    collectionMatchesFilter,
  );
  const uncategorized = filteredRequests.filter(
    (r) => !r.collectionId || !colIdSet.has(r.collectionId),
  );

  const flatCollectionOptions: Array<{ id: string; label: string }> = [];
  const collectOptions = (parentId: string, prefix: string) => {
    for (const col of childrenByParent.get(parentId) ?? []) {
      const label = prefix ? `${prefix} / ${col.name}` : col.name;
      flatCollectionOptions.push({ id: col.id, label });
      collectOptions(col.id, label);
    }
  };
  collectOptions("", "");

  function clearSelection() {
    setSelectedColIds(new Set());
    setSelectedReqIds(new Set());
    setSelectedHistIds(new Set());
  }

  function toggleCollectionSelected(colId: string) {
    const descCols = getDescendantCollectionIds(colId);
    const descColSet = new Set(descCols);
    const descReqIds = requests
      .filter((r) => r.collectionId && descColSet.has(r.collectionId))
      .map((r) => r.id);
    const nextChecked = !selectedColIds.has(colId);
    setSelectedColIds((prev) => {
      const next = new Set(prev);
      for (const id of descCols) {
        if (nextChecked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    setSelectedReqIds((prev) => {
      const next = new Set(prev);
      for (const id of descReqIds) {
        if (nextChecked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function toggleRequestSelected(reqId: string) {
    setSelectedReqIds((prev) => {
      const next = new Set(prev);
      if (next.has(reqId)) next.delete(reqId);
      else next.add(reqId);
      return next;
    });
  }

  function toggleHistorySelected(histId: string) {
    setSelectedHistIds((prev) => {
      const next = new Set(prev);
      if (next.has(histId)) next.delete(histId);
      else next.add(histId);
      return next;
    });
  }

  const visibleColIds = collections
    .filter(collectionMatchesFilter)
    .map((c) => c.id);
  const visibleReqIds = filteredRequests.map((r) => r.id);
  const visibleHistIds = filteredHistory.map((h) => h.id);

  const totalSelectable =
    sidebarMode === "collections"
      ? visibleColIds.length + visibleReqIds.length
      : visibleHistIds.length;
  const selectedCount =
    sidebarMode === "collections"
      ? selectedColIds.size + selectedReqIds.size
      : selectedHistIds.size;
  const allSelected =
    totalSelectable > 0 &&
    (sidebarMode === "collections"
      ? visibleColIds.every((id) => selectedColIds.has(id)) &&
        visibleReqIds.every((id) => selectedReqIds.has(id))
      : visibleHistIds.every((id) => selectedHistIds.has(id)));

  function toggleSelectAll() {
    if (sidebarMode === "collections") {
      if (allSelected) {
        setSelectedColIds(new Set());
        setSelectedReqIds(new Set());
      } else {
        setSelectedColIds(new Set(visibleColIds));
        setSelectedReqIds(new Set(visibleReqIds));
      }
    } else {
      if (allSelected) {
        setSelectedHistIds(new Set());
      } else {
        setSelectedHistIds(new Set(visibleHistIds));
      }
    }
  }

  async function handleBulkDelete() {
    if (bulkDeleting || selectedCount === 0) return;
    const msg =
      sidebarMode === "collections"
        ? `Delete ${selectedColIds.size} folder(s) and ${selectedReqIds.size} request(s)?`
        : `Delete ${selectedHistIds.size} history item(s)?`;
    if (!window.confirm(msg)) return;
    setBulkDeleting(true);
    try {
      await api("/api/rest/bulk-delete", {
        method: "POST",
        body: JSON.stringify(
          sidebarMode === "collections"
            ? {
                collectionIds: [...selectedColIds],
                requestIds: [...selectedReqIds],
                historyIds: [],
              }
            : {
                collectionIds: [],
                requestIds: [],
                historyIds: [...selectedHistIds],
              },
        ),
      });
      clearSelection();
      setSelectMode(false);
      await loadWorkspace();
    } finally {
      setBulkDeleting(false);
    }
  }

  function formatRequestForAi(req: {
    name?: string;
    method: string;
    url: string;
    params?: KeyValueItem[];
    headers?: KeyValueItem[];
    auth?: RestAuthConfig;
    bodyType?: string;
    bodyContent?: string;
  }): RestApiDragPayload {
    const lines: string[] = [
      `### ${req.method} ${req.url || "(no URL)"}`,
    ];
    if (req.name) lines.push(`- **Name**: ${req.name}`);
    const params = (req.params ?? []).filter((p) => p.enabled && p.key.trim());
    if (params.length > 0) {
      lines.push(`- **Query Params**:`);
      for (const p of params) lines.push(`  - \`${p.key}\`: \`${p.value}\``);
    }
    const headers = (req.headers ?? []).filter((h) => h.enabled && h.key.trim());
    if (headers.length > 0) {
      lines.push(`- **Headers**:`);
      for (const h of headers) lines.push(`  - \`${h.key}\`: \`${h.value}\``);
    }
    if (req.auth && req.auth.type !== "none") {
      if (req.auth.type === "bearer") {
        lines.push(`- **Auth**: Bearer (\`${req.auth.token || "{{token}}"}\`)`);
      } else if (req.auth.type === "basic") {
        lines.push(`- **Auth**: Basic (user: \`${req.auth.username}\`)`);
      } else if (req.auth.type === "apikey") {
        lines.push(
          `- **Auth**: API Key in ${req.auth.addTo} (\`${req.auth.key}\`: \`${req.auth.value}\`)`,
        );
      }
    }
    if (req.bodyType && req.bodyType !== "none" && req.bodyContent?.trim()) {
      const lang = req.bodyType === "json" ? "json" : "";
      lines.push(`- **Body (${req.bodyType})**:\n\`\`\`${lang}\n${req.bodyContent.slice(0, 8000)}\n\`\`\``);
    }
    const rawSlug = (req.name || req.url || "request")
      .replace(/^https?:\/\/[^/]+/i, "")
      .replace(/[^a-z0-9._-]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "request";
    return {
      label: `${req.method} ${req.url || req.name || ""}`.trim(),
      fileName: `${req.method}-${rawSlug}.api.md`,
      markdown: lines.join("\n"),
    };
  }

  function formatCollectionForAi(col: RestCollection): RestApiDragPayload {
    const descSet = new Set(getDescendantCollectionIds(col.id));
    const colReqs = requests.filter(
      (r) => r.collectionId && descSet.has(r.collectionId),
    );
    const sections = colReqs
      .slice(0, 30)
      .map((r) => formatRequestForAi(r).markdown);
    const header = `## Collection: ${col.name} (${colReqs.length} requests)`;
    const slug =
      col.name
        .replace(/[^a-z0-9._-]+/gi, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 36) || "collection";
    return {
      label: `Collection: ${col.name}`,
      fileName: `folder-${slug}.api.md`,
      markdown: [header, ...sections].join("\n\n").slice(0, 24000),
    };
  }

  function startApiDrag(
    e: DragEvent<HTMLElement>,
    payload: RestApiDragPayload,
  ) {
    e.dataTransfer.setData(REST_API_DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.setData("text/plain", payload.label);
    e.dataTransfer.effectAllowed = "copy";
  }

  function renderRequestRow(r: RestRequest) {
    const checked = selectedReqIds.has(r.id);
    return (
      <div
        key={r.id}
        className="rest-req-row"
        data-active={!selectMode && activeTab?.savedId === r.id}
        draggable={!selectMode}
        onDragStart={(e) => {
          if (selectMode) return;
          startApiDrag(e, formatRequestForAi(r));
        }}
      >
        {selectMode && (
          <input
            type="checkbox"
            className="rest-check"
            checked={checked}
            onChange={() => toggleRequestSelected(r.id)}
            aria-label={`Select ${r.name}`}
          />
        )}
        <button
          type="button"
          className="rest-req-btn"
          onClick={() =>
            selectMode ? toggleRequestSelected(r.id) : openSavedRequest(r)
          }
          title={r.url}
        >
          <span className="rest-method-pill" data-method={r.method}>
            {r.method}
          </span>
          <span className="rest-req-name">{r.name}</span>
        </button>
        {!selectMode && (
          <>
            <button
              type="button"
              className="ssh-subtab-close"
              onClick={() => void renameRequest(r)}
              title="Rename"
            >
              <Pencil size={11} />
            </button>
            <button
              type="button"
              className="ssh-subtab-close"
              onClick={() => void duplicateRequest(r)}
              title="Duplicate"
            >
              <Copy size={11} />
            </button>
            <button
              type="button"
              className="ssh-subtab-close"
              onClick={() => void deleteRequest(r)}
              title="Delete"
            >
              <Trash2 size={11} />
            </button>
          </>
        )}
      </div>
    );
  }

  function renderCollectionNode(col: RestCollection) {
    const childCols = (childrenByParent.get(col.id) ?? []).filter(
      collectionMatchesFilter,
    );
    const directReqs = term
      ? col.name.toLowerCase().includes(term)
        ? requests.filter((r) => r.collectionId === col.id)
        : filteredRequests.filter((r) => r.collectionId === col.id)
      : requests.filter((r) => r.collectionId === col.id);
    const collapsed = Boolean(collapsedCols[col.id]);
    const checked = selectedColIds.has(col.id);

    return (
      <div key={col.id} className="rest-col-group">
        <div
          className="rest-col-header"
          draggable={!selectMode}
          onDragStart={(e) => {
            if (selectMode) return;
            startApiDrag(e, formatCollectionForAi(col));
          }}
        >
          {selectMode && (
            <input
              type="checkbox"
              className="rest-check"
              checked={checked}
              onChange={() => toggleCollectionSelected(col.id)}
              aria-label={`Select folder ${col.name}`}
            />
          )}
          <button
            type="button"
            className="rest-col-toggle"
            onClick={() =>
              setCollapsedCols((prev) => ({ ...prev, [col.id]: !collapsed }))
            }
          >
            {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            <Folder size={13} />
            <span>{col.name}</span>
          </button>
          {!selectMode && (
            <>
              <button
                type="button"
                className="ssh-subtab-close"
                onClick={() => void createCollection(col.id)}
                title="New subfolder"
                aria-label={`New subfolder in ${col.name}`}
              >
                <FolderPlus size={11} />
              </button>
              <button
                type="button"
                className="ssh-subtab-close"
                onClick={() => handleExportCollection(col)}
                title="Export Postman JSON"
                aria-label={`Export ${col.name}`}
              >
                <Download size={11} />
              </button>
              <button
                type="button"
                className="ssh-subtab-close"
                onClick={() => void renameCollection(col)}
                title="Rename folder"
                aria-label={`Rename ${col.name}`}
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                className="ssh-subtab-close"
                onClick={() => void deleteCollection(col)}
                title="Delete folder"
                aria-label={`Delete ${col.name}`}
              >
                <Trash2 size={11} />
              </button>
            </>
          )}
        </div>
        {!collapsed && (childCols.length > 0 || directReqs.length > 0) && (
          <div className="rest-col-items">
            {childCols.map((sub) => renderCollectionNode(sub))}
            {directReqs.map((r) => renderRequestRow(r))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="ssh-app">
      <header className="ssh-tabstrip">
        <div
          className="ssh-tabs-scroll rest-tabs-bar"
          role="tablist"
          aria-label="API requests"
        >
          <div
            className="ssh-top-tab-wrap rest-home-tab-wrap"
            data-active={isHomeActive}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isHomeActive}
              className="ssh-top-tab rest-home-tab"
              data-active={isHomeActive}
              title="Home"
              onClick={() => setActiveTabId(HOME_TAB_ID)}
            >
              <Home size={13} aria-hidden="true" />
              <span className="rest-tab-label">Home</span>
            </button>
          </div>
          {tabs.map((tab) => {
            const isActive = tab.tabId === activeTabId;
            return (
              <div
                key={tab.tabId}
                className="ssh-top-tab-wrap"
                data-active={isActive}
                draggable
                onDragStart={(e) => startApiDrag(e, formatRequestForAi(tab))}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="ssh-top-tab"
                  data-active={isActive}
                  title={`${tab.method} ${tab.url || tab.name}`}
                  onClick={() => setActiveTabId(tab.tabId)}
                >
                  <span className="rest-method-pill" data-method={tab.method}>
                    {tab.method}
                  </span>
                  <span className="rest-tab-label">
                    {tab.name}
                    {tab.dirty ? " *" : ""}
                  </span>
                </button>
                <button
                  type="button"
                  className="ssh-subtab-close"
                  aria-label={`Close ${tab.name}`}
                  onClick={() => closeTab(tab.tabId)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {envTabs.map((et) => {
            const isActive = et.tabId === activeTabId;
            const label = et.name || "New Environment";
            return (
              <div
                key={et.tabId}
                className="ssh-top-tab-wrap"
                data-active={isActive}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="ssh-top-tab"
                  data-active={isActive}
                  title={`Environment: ${label}`}
                  onClick={() => setActiveTabId(et.tabId)}
                >
                  <span className="rest-method-pill rest-env-pill">ENV</span>
                  <span className="rest-tab-label">
                    {label}
                    {et.dirty ? " *" : ""}
                  </span>
                </button>
                <button
                  type="button"
                  className="ssh-subtab-close"
                  aria-label={`Close ${label}`}
                  onClick={() => closeEnvTab(et.tabId)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="ui-button settings-secondary ssh-icon-btn rest-tab-add"
            onClick={openNewTab}
            title="New request tab"
            aria-label="New request tab"
          >
            <Plus size={14} />
          </button>
        </div>

        <div className="ssh-top-actions">
          <span className="settings-select-wrap rest-env-select">
            <select
              className="settings-select"
              value={activeEnvId}
              onChange={(e) => setActiveEnvId(e.target.value)}
              aria-label="Active environment"
              title="Active environment for {{variables}}"
            >
              <option value="">No Environment</option>
              {environments.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name}
                </option>
              ))}
            </select>
            <ChevronDown
              size={15}
              className="settings-select-icon"
              aria-hidden="true"
            />
          </span>
          <button
            type="button"
            className="ui-button settings-secondary ssh-icon-btn"
            aria-pressed={aiOpen && aiTab === "environments"}
            onClick={() => {
              if (aiOpen && aiTab === "environments") {
                setAiOpen(false);
              } else {
                setAiTab("environments");
                setAiOpen(true);
              }
            }}
            title="Active environment variables ({{variables}})"
            aria-label="Active environment variables"
          >
            <Layers size={15} />
          </button>
          {canChat && (
            <button
              type="button"
              className="ui-button settings-secondary"
              aria-pressed={aiOpen && aiTab !== "environments"}
              onClick={() => {
                if (aiOpen && aiTab !== "environments") {
                  setAiOpen(false);
                } else {
                  setAiTab("chat");
                  setAiOpen(true);
                }
              }}
              title={
                aiOpen && aiTab !== "environments"
                  ? "Collapse AI & Scripts sidebar"
                  : "Open AI & Scripts sidebar"
              }
            >
              {aiOpen && aiTab !== "environments" ? (
                <PanelRightClose size={15} />
              ) : (
                <PanelRightOpen size={15} />
              )}
              <span>AI</span>
            </button>
          )}
          {canChat && (
            <a
              href="/"
              className="ui-button settings-secondary ssh-icon-btn"
              title="Home"
              aria-label="Home"
            >
              <Home size={15} />
            </a>
          )}
          <button
            type="button"
            className="ui-button theme-button"
            aria-label="Toggle theme"
            title="Toggle theme"
            onClick={onToggleTheme}
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            type="button"
            className="ui-button"
            aria-label={`Sign out ${user.username}`}
            title="Sign out"
            onClick={onLogout}
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      <main className="rest-workbench">
        <aside
          id="rest-sidebar"
          className="rest-sidebar"
          style={
            {
              "--rest-sidebar-width": `${clamp(sidebarWidth, minRestSidebarWidth, sidebarWidthLimit)}px`,
            } as CSSProperties
          }
        >
          <div className="rest-sidebar-modes">
            <button
              type="button"
              className="ssh-conn-btn"
              data-active={sidebarMode === "collections"}
              onClick={() => {
                setSidebarMode("collections");
                clearSelection();
              }}
            >
              <Folder size={13} /> Collections
            </button>
            <button
              type="button"
              className="ssh-conn-btn"
              data-active={sidebarMode === "environments"}
              onClick={() => {
                setSidebarMode("environments");
                setSelectMode(false);
                clearSelection();
              }}
            >
              <Layers size={13} /> Environments
            </button>
            <button
              type="button"
              className="ssh-conn-btn"
              data-active={sidebarMode === "history"}
              onClick={() => {
                setSidebarMode("history");
                clearSelection();
              }}
            >
              <Clock size={13} /> History
            </button>
          </div>

          <div className="rest-sidebar-tools">
            <input
              type="search"
              placeholder="Filter…"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
            {sidebarMode !== "environments" && (
              <button
                type="button"
                className="ui-button settings-secondary ssh-icon-btn"
                aria-pressed={selectMode}
                onClick={() => {
                  setSelectMode((v) => !v);
                  clearSelection();
                }}
                title={
                  selectMode ? "Exit selection" : "Select multiple to delete"
                }
                aria-label={
                  selectMode ? "Exit selection" : "Select multiple to delete"
                }
              >
                <CheckSquare size={14} />
              </button>
            )}
            {sidebarMode === "collections" ? (
              <>
                <button
                  type="button"
                  className="ui-button settings-secondary ssh-icon-btn"
                  onClick={() => {
                    setImportError("");
                    setImportJson("");
                    setImportOpen(true);
                  }}
                  title="Import Postman JSON"
                  aria-label="Import Postman JSON"
                >
                  <Upload size={14} />
                </button>
                <button
                  type="button"
                  className="ui-button settings-secondary ssh-icon-btn"
                  onClick={() => void createCollection()}
                  title="New collection"
                  aria-label="New collection"
                >
                  <FolderPlus size={14} />
                </button>
                <button
                  type="button"
                  className="ui-button settings-secondary ssh-icon-btn"
                  onClick={openNewTab}
                  title="New request"
                  aria-label="New request"
                >
                  <Plus size={14} />
                </button>
              </>
            ) : sidebarMode === "environments" ? (
              <>
                <button
                  type="button"
                  className="ui-button settings-secondary ssh-icon-btn"
                  onClick={() => {
                    setImportError("");
                    setImportJson("");
                    setImportOpen(true);
                  }}
                  title="Import Postman Environment JSON"
                  aria-label="Import Postman Environment JSON"
                >
                  <Upload size={14} />
                </button>
                <button
                  type="button"
                  className="ui-button settings-secondary ssh-icon-btn"
                  onClick={() => openEnvTab()}
                  title="New environment"
                  aria-label="New environment"
                >
                  <Plus size={14} />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="ui-button settings-danger ssh-icon-btn"
                onClick={() => void clearAllHistory()}
                title="Clear all history"
                aria-label="Clear all history"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>

          {selectMode && sidebarMode !== "environments" && (
            <div className="rest-bulk-bar">
              <label className="rest-select-all">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                />
                <span>
                  All ({selectedCount}/{totalSelectable})
                </span>
              </label>
              <button
                type="button"
                className="ui-button settings-danger settings-compact-btn"
                disabled={selectedCount === 0 || bulkDeleting}
                onClick={() => void handleBulkDelete()}
              >
                <Trash2 size={12} />
                <span>Delete ({selectedCount})</span>
              </button>
            </div>
          )}

          <div className="rest-sidebar-list">
            {sidebarMode === "collections" ? (
              <>
                {rootCollections.map((col) => renderCollectionNode(col))}
                {uncategorized.map((r) => renderRequestRow(r))}
                {rootCollections.length === 0 && uncategorized.length === 0 && (
                  <p className="db-sidebar-empty">No saved requests yet.</p>
                )}
              </>
            ) : sidebarMode === "environments" ? (
              filteredEnvironments.length === 0 ? (
                <p className="db-sidebar-empty">
                  No environments yet. Click + to create one.
                </p>
              ) : (
                filteredEnvironments.map((env) => {
                  const isActiveEnv = activeEnvId === env.id;
                  const isOpenEnvTab = activeEnvTab?.envId === env.id;
                  const enabledCount = env.variables.filter(
                    (v) => v.enabled && v.key.trim(),
                  ).length;
                  return (
                    <div
                      key={env.id}
                      className="rest-req-row rest-env-row"
                      data-active={isOpenEnvTab || isActiveEnv}
                    >
                      <button
                        type="button"
                        className="rest-req-btn"
                        onClick={() => openEnvTab(env)}
                        title={`Open ${env.name} in tab`}
                      >
                        <span
                          className="rest-env-dot"
                          data-active={isActiveEnv}
                          aria-hidden="true"
                        />
                        <span className="rest-req-name">{env.name}</span>
                        <small>{enabledCount}</small>
                      </button>
                      <button
                        type="button"
                        className="ssh-subtab-close"
                        onClick={() => openEnvTab(env)}
                        title="Open in tab"
                        aria-label={`Edit ${env.name}`}
                      >
                        <Pencil size={11} />
                      </button>
                      <button
                        type="button"
                        className="ssh-subtab-close"
                        onClick={() => void duplicateEnvironment(env)}
                        title="Duplicate environment"
                        aria-label={`Duplicate ${env.name}`}
                      >
                        <Copy size={11} />
                      </button>
                      <button
                        type="button"
                        className="ssh-subtab-close"
                        onClick={() => handleExportEnvironment(env)}
                        title="Export Postman Environment JSON"
                        aria-label={`Export ${env.name}`}
                      >
                        <Download size={11} />
                      </button>
                      <button
                        type="button"
                        className="ssh-subtab-close"
                        onClick={() => void deleteEnvironment(env.id)}
                        title="Delete environment"
                        aria-label={`Delete ${env.name}`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  );
                })
              )
            ) : filteredHistory.length === 0 ? (
              <p className="db-sidebar-empty">No history yet.</p>
            ) : (
              filteredHistory.map((h) => {
                const checked = selectedHistIds.has(h.id);
                return (
                  <button
                    key={h.id}
                    type="button"
                    className="rest-hist-item"
                    data-selected={selectMode && checked ? "true" : undefined}
                    draggable={!selectMode}
                    onDragStart={(e) => {
                      if (selectMode) return;
                      startApiDrag(e, formatRequestForAi(h.request));
                    }}
                    onClick={() =>
                      selectMode
                        ? toggleHistorySelected(h.id)
                        : openHistoryItem(h)
                    }
                    title={h.url}
                  >
                    {selectMode && (
                      <input
                        type="checkbox"
                        className="rest-check"
                        checked={checked}
                        readOnly
                        tabIndex={-1}
                        aria-hidden="true"
                      />
                    )}
                    <span className="rest-method-pill" data-method={h.method}>
                      {h.method}
                    </span>
                    <span className="rest-req-name">{h.url}</span>
                    {h.status != null && <small>{h.status}</small>}
                  </button>
                );
              })
            )}
          </div>
        </aside>
        <SidebarSplitter
          axis="x"
          className="rest-sidebar-splitter"
          controls="rest-sidebar"
          label="Resize API sidebar"
          min={minRestSidebarWidth}
          max={sidebarWidthLimit}
          step={16}
          value={clamp(sidebarWidth, minRestSidebarWidth, sidebarWidthLimit)}
          onChange={setSidebarWidth}
        />

        <div className="rest-main">
          {isHomeActive && (() => {
            const seenRecent = new Set<string>();
            const recentUnique = history.filter((h) => {
              const key = `${h.method} ${h.url}`;
              if (seenRecent.has(key)) return false;
              seenRecent.add(key);
              return true;
            }).slice(0, 8);
            return (
              <section className="rest-home" aria-label="API Client Home">
                <div className="rest-home-card">
                  <header className="rest-home-head">
                    <h1>API Workspace</h1>
                    <div className="rest-home-stats">
                      <span className="rest-home-stat">
                        <Folder size={12} aria-hidden="true" />
                        <strong>{collections.length}</strong> Collections
                      </span>
                      <span className="rest-home-stat">
                        <FileCode2 size={12} aria-hidden="true" />
                        <strong>{requests.length}</strong> Requests
                      </span>
                      <span className="rest-home-stat">
                        <Layers size={12} aria-hidden="true" />
                        <strong>{environments.length}</strong> Envs
                      </span>
                    </div>
                  </header>

                  <div className="rest-home-url-bar">
                    <span
                      className="settings-select-wrap rest-home-method"
                      data-method={homeMethod}
                    >
                      <select
                        className="settings-select"
                        value={homeMethod}
                        aria-label="HTTP method"
                        onChange={(e) =>
                          setHomeMethod(
                            e.target.value as RestOpenTab["method"],
                          )
                        }
                      >
                        {(
                          [
                            "GET",
                            "POST",
                            "PUT",
                            "PATCH",
                            "DELETE",
                            "HEAD",
                            "OPTIONS",
                          ] as const
                        ).map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        size={14}
                        className="settings-select-icon"
                        aria-hidden="true"
                      />
                    </span>
                    <input
                      type="text"
                      className="rest-home-url-input"
                      value=""
                      placeholder="Enter URL to start a new request (e.g. https://api.example.com/users)…"
                      aria-label="Quick request URL"
                      onChange={(e) => {
                        if (e.target.value) {
                          promoteHomeToRequest(e.target.value, homeMethod);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ui-button work-primary rest-home-new-btn"
                      onClick={openNewTab}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>New</span>
                    </button>
                  </div>

                  <div className="rest-home-quick-grid">
                    <button
                      type="button"
                      className="rest-home-action-card"
                      onClick={openNewTab}
                    >
                      <span className="rest-home-action-icon" aria-hidden="true">
                        <Plus size={15} />
                      </span>
                      <span className="rest-home-action-text">
                        <strong>New Request</strong>
                        <small>Start a blank HTTP request tab</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="rest-home-action-card"
                      onClick={() => {
                        setImportError("");
                        setImportJson("");
                        setImportOpen(true);
                      }}
                    >
                      <span className="rest-home-action-icon" aria-hidden="true">
                        <Upload size={15} />
                      </span>
                      <span className="rest-home-action-text">
                        <strong>Import Postman</strong>
                        <small>Collection v2.0 / v2.1 &amp; Env JSON</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="rest-home-action-card"
                      onClick={() => openEnvTab()}
                    >
                      <span className="rest-home-action-icon" aria-hidden="true">
                        <Layers size={15} />
                      </span>
                      <span className="rest-home-action-text">
                        <strong>New Environment</strong>
                        <small>Manage {"{{variables}}"} per stage</small>
                      </span>
                    </button>
                  </div>

                  {recentUnique.length > 0 && (
                    <div className="rest-home-recent">
                      <h2>Recent Requests</h2>
                      <div className="rest-home-recent-card">
                        {recentUnique.map((h) => {
                          const tone =
                            h.status == null
                              ? undefined
                              : h.status >= 200 && h.status < 300
                                ? "success"
                                : h.status >= 500
                                  ? "danger"
                                  : "warning";
                          return (
                            <button
                              key={h.id}
                              type="button"
                              className="rest-home-recent-item"
                              onClick={() => openHistoryItem(h)}
                            >
                              <span
                                className="rest-method-pill"
                                data-method={h.method}
                              >
                                {h.method}
                              </span>
                              <span className="rest-home-recent-url">
                                {h.url}
                              </span>
                              {h.status != null && (
                                <span
                                  className="rest-status-pill"
                                  data-tone={tone}
                                >
                                  {h.status}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            );
          })()}
          {tabs.map((tab) => (
            <RestRequestEditor
              key={tab.tabId}
              tab={tab}
              active={tab.tabId === activeTabId}
              activeEnvVariables={
                environments.find((e) => e.id === activeEnvId)?.variables ?? []
              }
              onChange={(patch) => updateTab(tab.tabId, patch)}
              onSend={() => void sendTab(tab.tabId)}
              onSave={() => void handleSaveTab(tab.tabId)}
            />
          ))}
          {activeEnvTab && (
            <section
              className="rest-env-tab-editor"
              aria-label={`Environment ${activeEnvTab.name || "New"}`}
            >
              <header className="rest-env-tab-bar">
                <div className="rest-env-tab-title">
                  <Layers size={16} aria-hidden="true" />
                  <input
                    type="text"
                    className="rest-env-tab-name"
                    value={activeEnvTab.name}
                    placeholder="Environment name (e.g. Production, Staging)"
                    aria-label="Environment name"
                    onChange={(e) =>
                      updateEnvTab(activeEnvTab.tabId, { name: e.target.value })
                    }
                  />
                </div>
                <div className="rest-env-actions">
                  {activeEnvTab.envId && (
                    <>
                      <button
                        type="button"
                        className="ui-button settings-secondary settings-compact-btn"
                        data-active={activeEnvId === activeEnvTab.envId}
                        onClick={() =>
                          setActiveEnvId(
                            activeEnvId === activeEnvTab.envId
                              ? ""
                              : activeEnvTab.envId!,
                          )
                        }
                        title={
                          activeEnvId === activeEnvTab.envId
                            ? "Deactivate environment"
                            : "Set as active environment"
                        }
                      >
                        <Check size={14} />
                        <span>
                          {activeEnvId === activeEnvTab.envId
                            ? "Active"
                            : "Set Active"}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-secondary ssh-icon-btn"
                        onClick={() => {
                          const current = environments.find(
                            (e) => e.id === activeEnvTab.envId,
                          );
                          if (current) void duplicateEnvironment(current);
                        }}
                        title="Duplicate environment"
                        aria-label="Duplicate environment"
                      >
                        <Copy size={14} />
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-secondary ssh-icon-btn"
                        onClick={() => {
                          const current = environments.find(
                            (e) => e.id === activeEnvTab.envId,
                          );
                          if (current) handleExportEnvironment(current);
                        }}
                        title="Export Postman JSON"
                        aria-label="Export environment"
                      >
                        <Download size={14} />
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-danger ssh-icon-btn"
                        onClick={() =>
                          void deleteEnvironment(activeEnvTab.envId!)
                        }
                        title="Delete environment"
                        aria-label="Delete environment"
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="ui-button settings-save settings-compact-btn"
                    disabled={!activeEnvTab.name.trim() || activeEnvTab.saving}
                    onClick={() => void saveEnvTab(activeEnvTab.tabId)}
                  >
                    <Save size={14} />
                    <span>{activeEnvTab.envId ? "Save" : "Create"}</span>
                  </button>
                </div>
              </header>

              <div className="rest-env-tab-subbar">
                <input
                  type="search"
                  placeholder="Filter variables…"
                  value={activeEnvTab.filter}
                  onChange={(e) =>
                    updateEnvTab(activeEnvTab.tabId, {
                      filter: e.target.value,
                      dirty: activeEnvTab.dirty,
                    })
                  }
                />
                <span className="rest-env-tab-count">
                  {
                    activeEnvTab.variables.filter(
                      (v) => v.enabled && v.key.trim(),
                    ).length
                  }{" "}
                  active / {activeEnvTab.variables.length} total
                </span>
                <button
                  type="button"
                  className="ui-button settings-secondary settings-compact-btn"
                  onClick={() =>
                    updateEnvTab(activeEnvTab.tabId, {
                      variables: [
                        ...activeEnvTab.variables,
                        { key: "", value: "", enabled: true },
                      ],
                    })
                  }
                >
                  <Plus size={12} />
                  <span>Add variable</span>
                </button>
              </div>

              <div className="rest-env-tab-body">
                <div className="rest-env-tab-grid-head">
                  <span />
                  <span>Variable</span>
                  <span>Value</span>
                  <span />
                </div>
                {activeEnvTab.variables
                  .map((v, idx) => ({ v, idx }))
                  .filter(({ v }) => {
                    const q = activeEnvTab.filter.trim().toLowerCase();
                    return (
                      !q ||
                      v.key.toLowerCase().includes(q) ||
                      v.value.toLowerCase().includes(q)
                    );
                  })
                  .map(({ v, idx }) => (
                    <div key={idx} className="rest-env-tab-row">
                      <input
                        type="checkbox"
                        checked={v.enabled}
                        aria-label={`Enable variable ${v.key || idx + 1}`}
                        onChange={(e) =>
                          updateEnvTab(activeEnvTab.tabId, {
                            variables: activeEnvTab.variables.map((it, i) =>
                              i === idx
                                ? { ...it, enabled: e.target.checked }
                                : it,
                            ),
                          })
                        }
                      />
                      <input
                        type="text"
                        value={v.key}
                        placeholder="variableKey"
                        onChange={(e) =>
                          updateEnvTab(activeEnvTab.tabId, {
                            variables: activeEnvTab.variables.map((it, i) =>
                              i === idx ? { ...it, key: e.target.value } : it,
                            ),
                          })
                        }
                      />
                      <input
                        type="text"
                        value={v.value}
                        placeholder="value"
                        onChange={(e) =>
                          updateEnvTab(activeEnvTab.tabId, {
                            variables: activeEnvTab.variables.map((it, i) =>
                              i === idx ? { ...it, value: e.target.value } : it,
                            ),
                          })
                        }
                        onKeyDown={(e) => {
                          if (
                            e.key === "Enter" &&
                            idx === activeEnvTab.variables.length - 1
                          ) {
                            e.preventDefault();
                            updateEnvTab(activeEnvTab.tabId, {
                              variables: [
                                ...activeEnvTab.variables,
                                { key: "", value: "", enabled: true },
                              ],
                            });
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="ssh-subtab-close"
                        onClick={() =>
                          updateEnvTab(activeEnvTab.tabId, {
                            variables: activeEnvTab.variables.filter(
                              (_, i) => i !== idx,
                            ),
                          })
                        }
                        title="Remove variable"
                        aria-label="Remove variable"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
              </div>

              <footer className="rest-env-tab-footer">
                <small>
                  Use <code>&#123;&#123;variable&#125;&#125;</code> in URL,
                  params, headers, auth, body, or Pre/Post scripts.
                </small>
              </footer>
            </section>
          )}
        </div>

        {aiOpen && (
          <>
            <SidebarSplitter
              axis="x"
              className="rest-ai-splitter"
              controls="rest-ai-sidebar"
              label="Resize right sidebar"
              min={minRestAiWidth}
              max={aiWidthLimit}
              step={24}
              scale={-1}
              value={clamp(aiWidth, minRestAiWidth, aiWidthLimit)}
              onChange={setAiWidth}
            />
            <aside
              id="rest-ai-sidebar"
              className="rest-ai-sidebar"
              style={
                {
                  "--rest-ai-width": `${clamp(aiWidth, minRestAiWidth, aiWidthLimit)}px`,
                } as CSSProperties
              }
              aria-label="Right sidebar"
            >
              <header className="rest-ai-header">
                <div
                  className="rest-ai-tabs"
                  role="tablist"
                  aria-label="Right sidebar view"
                >
                  {canChat && (
                    <>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={aiTab === "chat"}
                        className="ssh-conn-btn"
                        data-active={aiTab === "chat"}
                        onClick={() => setAiTab("chat")}
                      >
                        <Bot size={13} />
                        <span>Chat</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={aiTab === "files"}
                        className="ssh-conn-btn"
                        data-active={aiTab === "files"}
                        onClick={() => setAiTab("files")}
                      >
                        <FileCode2 size={13} />
                        <span>Scripts</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={aiTab === "environments"}
                    className="ssh-conn-btn"
                    data-active={aiTab === "environments"}
                    onClick={() => setAiTab("environments")}
                  >
                    <Layers size={13} />
                    <span>Environments</span>
                  </button>
                </div>
                <button
                  type="button"
                  className="ui-button settings-secondary ssh-icon-btn"
                  aria-label="Close right sidebar"
                  title="Close sidebar"
                  onClick={() => setAiOpen(false)}
                >
                  <X size={15} />
                </button>
              </header>

              <div className="rest-ai-body">
                <div
                  className="rest-ai-pane rest-env-pane"
                  hidden={aiTab !== "environments"}
                >
                  {!activeEnv ? (
                    <div className="rest-empty-state">
                      <span className="rest-empty-icon">
                        <Layers size={18} />
                      </span>
                      <strong>No active environment</strong>
                      <small>
                        Select an environment in the top bar or manage
                        environments from the left sidebar.
                      </small>
                    </div>
                  ) : (
                    <>
                      <div className="rest-env-editor">
                        <div className="rest-env-vars">
                          <div className="rest-env-vars-head">
                            <span className="rest-env-active-title">
                              <span
                                className="rest-env-dot"
                                data-active="true"
                                aria-hidden="true"
                              />
                              <strong title={activeEnv.name}>
                                {activeEnv.name}
                              </strong>
                              <small>
                                (
                                {
                                  quickEnvVars.filter((v) => v.key.trim())
                                    .length
                                }
                                )
                              </small>
                            </span>
                            <button
                              type="button"
                              className="ui-button settings-secondary settings-compact-btn"
                              onClick={() => {
                                setQuickEnvVars((prev) => [
                                  ...prev,
                                  { key: "", value: "", enabled: true },
                                ]);
                                setQuickEnvDirty(true);
                              }}
                              title="Add variable"
                            >
                              <Plus size={12} />
                              <span>Add</span>
                            </button>
                          </div>
                          <div className="rest-env-vars-list">
                            {quickEnvVars.map((v, idx) => (
                              <div key={idx} className="rest-env-var-row">
                                <input
                                  type="checkbox"
                                  checked={v.enabled}
                                  aria-label={`Enable variable ${v.key || idx + 1}`}
                                  onChange={(e) => {
                                    setQuickEnvVars((prev) =>
                                      prev.map((it, i) =>
                                        i === idx
                                          ? { ...it, enabled: e.target.checked }
                                          : it,
                                      ),
                                    );
                                    setQuickEnvDirty(true);
                                  }}
                                />
                                <input
                                  type="text"
                                  value={v.key}
                                  placeholder="variableKey"
                                  onChange={(e) => {
                                    setQuickEnvVars((prev) =>
                                      prev.map((it, i) =>
                                        i === idx
                                          ? { ...it, key: e.target.value }
                                          : it,
                                      ),
                                    );
                                    setQuickEnvDirty(true);
                                  }}
                                />
                                <input
                                  type="text"
                                  value={v.value}
                                  placeholder="value"
                                  onChange={(e) => {
                                    setQuickEnvVars((prev) =>
                                      prev.map((it, i) =>
                                        i === idx
                                          ? { ...it, value: e.target.value }
                                          : it,
                                      ),
                                    );
                                    setQuickEnvDirty(true);
                                  }}
                                />
                                <button
                                  type="button"
                                  className="ssh-subtab-close"
                                  onClick={() => {
                                    setQuickEnvVars((prev) =>
                                      prev.filter((_, i) => i !== idx),
                                    );
                                    setQuickEnvDirty(true);
                                  }}
                                  title="Remove variable"
                                  aria-label="Remove variable"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>

                      <footer className="rest-env-footer">
                        <small>
                          Use <code>&#123;&#123;key&#125;&#125;</code> in
                          requests.
                        </small>
                        <button
                          type="button"
                          className="ui-button settings-save settings-compact-btn"
                          disabled={!quickEnvDirty || quickEnvSaving}
                          onClick={() => void saveQuickEnvVars()}
                        >
                          <Save size={12} />
                          <span>Save</span>
                        </button>
                      </footer>
                    </>
                  )}
                </div>

                {canChat &&
                  (aiLoading ? (
                    <p
                      className="db-sidebar-empty"
                      hidden={aiTab === "environments"}
                    >
                      Loading AI workspace…
                    </p>
                  ) : aiError ? (
                    <div
                      className="rest-empty-state"
                      hidden={aiTab === "environments"}
                    >
                      <p className="chat-error" role="alert">
                        {aiError}
                      </p>
                      <button
                        type="button"
                        className="ui-button settings-secondary"
                        onClick={() => void loadAiWorkspace()}
                      >
                        Retry
                      </button>
                    </div>
                  ) : aiProject ? (
                    <>
                      <div className="rest-ai-pane" hidden={aiTab !== "chat"}>
                        <AgyChatPanel
                          key={aiProject.id}
                          project={aiProject}
                          requestConfirm={setConfirmAction}
                          onOpenProjects={() => setAiTab("files")}
                          welcomeTitle="API Test Script Assistant"
                          welcomeSubtitle="Create and run standalone automated HTTP/REST API test scripts (Node.js, Python, curl) inside rest-scripts."
                          welcomeSuggestions={[
                            "Write a Node.js script to test login and authenticated CRUD endpoints",
                            "Create an API regression test suite with status & JSON schema assertions",
                            "Write a stress/latency test script for an API endpoint and print a summary",
                          ]}
                          codexProfiles={codexProfiles}
                          canViewQuota={user.role === "admin"}
                          isAdmin={user.role === "admin"}
                          currentUserId={user.id}
                          quotaUsage={aiQuotaUsage}
                          onQuotaUsage={setAiQuotaUsage}
                          initialSessionId={aiSessionId}
                          onSessionChange={(id) => setAiSessionId(id ?? "")}
                          historyOpen={aiHistoryOpen}
                          historyTarget={aiHistoryTarget}
                          onToggleHistory={() => setAiHistoryOpen((v) => !v)}
                          onCloseHistory={() => setAiHistoryOpen(false)}
                          onFilesChanged={() =>
                            setAiFilesRevision((v) => v + 1)
                          }
                          defaultModel={user.defaultModel ?? null}
                          onOpenFile={(filePath) => {
                            setAiTab("files");
                            void openScriptFile(filePath);
                          }}
                        />
                        {aiHistoryOpen && (
                          <div
                            id="conversation-history"
                            className="rest-ai-history-drawer"
                            aria-label="Conversation history"
                            ref={setAiHistoryTarget}
                          />
                        )}
                      </div>

                      <div className="rest-ai-pane" hidden={aiTab !== "files"}>
                        <div className="rest-ai-path">
                          Folder: <code>rest-scripts/</code>
                        </div>
                        <ProjectSidebar
                          activeProject={aiProject}
                          onOpenFile={(filePath) =>
                            void openScriptFile(filePath)
                          }
                          activeFilePath={scriptFile?.path ?? null}
                          refreshTrigger={aiFilesRevision}
                          gitStatus={null}
                          onFilesChanged={() =>
                            setAiFilesRevision((v) => v + 1)
                          }
                          requestConfirm={setConfirmAction}
                        />
                        {scriptFile && (
                          <div className="rest-script-editor">
                            <div className="rest-script-editor-bar">
                              <strong title={scriptFile.path}>
                                {scriptFile.path}
                                {scriptFile.content !== scriptFile.savedContent
                                  ? " *"
                                  : ""}
                              </strong>
                              <div className="rest-script-editor-actions">
                                <button
                                  type="button"
                                  className="ui-button settings-save settings-compact-btn"
                                  disabled={
                                    scriptFile.saving ||
                                    scriptFile.content ===
                                      scriptFile.savedContent
                                  }
                                  title="Save script file"
                                  onClick={() => void saveScriptFile()}
                                >
                                  <Save size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="ui-button settings-secondary settings-compact-btn"
                                  title="Close script editor"
                                  onClick={() => setScriptFile(null)}
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            </div>
                            <textarea
                              className="rest-body-textarea"
                              value={scriptFile.content}
                              onChange={(e) =>
                                setScriptFile((prev) =>
                                  prev
                                    ? { ...prev, content: e.target.value }
                                    : prev,
                                )
                              }
                              spellCheck={false}
                            />
                          </div>
                        )}
                      </div>
                    </>
                  ) : null)}
              </div>
            </aside>
          </>
        )}
      </main>

      {confirmAction && (
        <WorkspaceConfirm
          action={confirmAction}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => {
            const run = confirmAction.run;
            setConfirmAction(null);
            run();
          }}
        />
      )}

      {saveModalTabId && (
        <div
          className="ssh-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSaveModalTabId(null);
          }}
        >
          <div
            className="ssh-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Save request"
          >
            <header className="ssh-modal-header">
              <strong>Save request</strong>
              <button
                type="button"
                className="ui-button popup-btn popup-btn-cancel"
                onClick={() => setSaveModalTabId(null)}
                aria-label="Close"
              >
                <X size={15} />
              </button>
            </header>
            <div className="ssh-modal-body">
              <label className="ssh-field">
                <span>Request name</span>
                <input
                  type="text"
                  value={saveName}
                  onChange={(e) => setSaveName(e.target.value)}
                  placeholder="e.g. Get User Profile"
                  autoFocus
                />
              </label>
              <label className="ssh-field">
                <span>Collection</span>
                <span className="settings-select-wrap">
                  <select
                    className="settings-select"
                    value={saveColId}
                    onChange={(e) => setSaveColId(e.target.value)}
                  >
                    <option value="">Uncategorized</option>
                    {flatCollectionOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    size={15}
                    className="settings-select-icon"
                    aria-hidden="true"
                  />
                </span>
              </label>
              <footer className="ssh-modal-footer">
                <button
                  type="button"
                  className="ui-button popup-btn popup-btn-cancel"
                  onClick={() => setSaveModalTabId(null)}
                  title="Cancel"
                  aria-label="Cancel"
                >
                  <X size={15} />
                </button>
                <button
                  type="button"
                  className="ui-button popup-btn popup-btn-confirm"
                  disabled={!saveName.trim()}
                  onClick={() => void confirmSaveModal()}
                  title="Save"
                  aria-label="Save"
                >
                  <Check size={16} />
                </button>
              </footer>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <div
          className="ssh-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setImportOpen(false);
          }}
        >
          <div
            className="ssh-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Import Postman JSON"
          >
            <header className="ssh-modal-header">
              <strong>Import Postman JSON</strong>
              <button
                type="button"
                className="ui-button popup-btn popup-btn-cancel"
                onClick={() => setImportOpen(false)}
                aria-label="Close"
              >
                <X size={15} />
              </button>
            </header>
            <div className="ssh-modal-body">
              {importError && (
                <p className="chat-error" role="alert">
                  {importError}
                </p>
              )}
              <div className="rest-import-file-row">
                <button
                  type="button"
                  className="ui-button settings-secondary"
                  onClick={() => importFileRef.current?.click()}
                >
                  <Upload size={14} /> Choose .json file
                </button>
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    void file.text().then((text) => setImportJson(text));
                    e.target.value = "";
                  }}
                />
                <small className="ssh-field-hint">
                  Supports Postman Collection v2.0 / v2.1 &amp; Environment JSON
                </small>
              </div>
              <label className="ssh-field">
                <span>Or paste JSON directly</span>
                <textarea
                  rows={8}
                  value={importJson}
                  onChange={(e) => setImportJson(e.target.value)}
                  placeholder='{"info": {"name": "My API"}, "item": [...]}'
                  spellCheck={false}
                />
              </label>
              <footer className="ssh-modal-footer">
                <button
                  type="button"
                  className="ui-button popup-btn popup-btn-cancel"
                  onClick={() => setImportOpen(false)}
                  disabled={importing}
                  title="Cancel"
                  aria-label="Cancel"
                >
                  <X size={15} />
                </button>
                <button
                  type="button"
                  className="ui-button popup-btn popup-btn-confirm"
                  disabled={importing || !importJson.trim()}
                  onClick={() => void handleImportPostman()}
                  title="Import"
                  aria-label="Import"
                >
                  <Check size={16} />
                </button>
              </footer>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
