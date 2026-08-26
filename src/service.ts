import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ManageBacWebClient } from "./managebacWebClient.js";
import {
  CAS_SEEDS,
  EE_SEEDS,
  computeGpaSummary,
  dedupeAnnouncements,
  dedupeDeadlines,
  dedupeGrades,
  dedupeResources,
  extractAllTasksDeadlinesFromText,
  extractAssignmentDetails,
  extractCriterionScoresFromText,
  extractProgramInfo,
  extractRawItems,
  extractResourceLinks,
  extractTasksAndDeadlinesFromText,
  performSubmission,
  toAnnouncementItems,
  toDeadlineItems,
  toGradeItems,
} from "./extractors.js";
import {
  AnnouncementItem,
  AssignmentDetails,
  ClassSummary,
  DeadlineItem,
  DownloadedFile,
  GpaSummary,
  GradeItem,
  GradeWeightItem,
  LinkSummary,
  PageSnapshot,
  ProgramInfo,
  ResourceItem,
  SubmissionResult,
} from "./types.js";

type DiscoveryKind = "deadline" | "grade" | "resource" | "announcement";

interface DiscoveryResult {
  snapshots: PageSnapshot[];
  errors: Array<{ path: string; message: string }>;
}

interface DeadlineOptions {
  daysAhead: number;
  includeCompleted: boolean;
  maxItems: number;
  view: DeadlineView;
  path?: string;
}

interface GradeOptions {
  maxItems: number;
  path?: string;
}

interface ClassSelector {
  classId?: string;
  className?: string;
  path?: string;
}

interface ClassDeadlineOptions extends DeadlineOptions, ClassSelector {}

interface ClassGradeOptions extends GradeOptions, ClassSelector {}

interface RecentClassGradeOptions extends ClassSelector {
  limit: number;
}

interface ClassWeightOptions extends ClassSelector {
  maxItems: number;
}

interface AnnouncementOptions {
  maxItems: number;
  path?: string;
}

interface ClassResourceOptions extends ClassSelector {
  maxItems: number;
}

const CLASS_SEEDS = ["/", "/student", "/student/dashboard", "/student/classes", "/classes"];

type DeadlineView = "upcoming" | "past" | "overdue" | "all";
type ConcreteDeadlineView = Exclude<DeadlineView, "all">;

const TASKS_AND_DEADLINES_PATH = "/student/tasks_and_deadlines";

const GRADE_SEEDS = [
  "/",
  "/student",
  "/student/classes",
  "/classes",
  "/student/grades",
  "/grades",
  "/student/reports",
  "/reports",
  "/student/transcript",
];

const ANNOUNCEMENT_SEEDS = [
  "/",
  "/student",
  "/student/dashboard",
  "/student/announcements",
  "/announcements",
  "/student/news",
  "/student/notices",
];

export class ManageBacService {
  constructor(private readonly client: ManageBacWebClient) {}

  async checkSession(): Promise<{
    ok: boolean;
    title: string;
    url: string;
    linkCount: number;
  }> {
    const snapshot = await this.client.snapshot("/");
    return {
      ok: true,
      title: snapshot.title,
      url: snapshot.url,
      linkCount: snapshot.links.length,
    };
  }

  async listLinks(path = "/", match?: string): Promise<{ page: string; links: LinkSummary[] }> {
    const snapshot = await this.client.snapshot(path);
    const matcher = match ? new RegExp(escapeRegExp(match), "i") : undefined;
    const links = matcher
      ? snapshot.links.filter((link) => matcher.test(`${link.text} ${link.href}`))
      : snapshot.links;

    return {
      page: snapshot.url,
      links: links.slice(0, 150),
    };
  }

  async debugSnapshot(path = "/", maxChars = 8_000): Promise<PageSnapshot> {
    const snapshot = await this.client.snapshot(path);
    return {
      ...snapshot,
      text: snapshot.text.slice(0, maxChars),
      links: snapshot.links.slice(0, 150),
    };
  }

  async getClasses(): Promise<{
    items: ClassSummary[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const snapshots: PageSnapshot[] = [];
    const errors: Array<{ path: string; message: string }> = [];

    for (const path of CLASS_SEEDS) {
      try {
        snapshots.push(await this.client.snapshot(path));
      } catch (error) {
        errors.push({ path, message: errorMessage(error) });
      }
    }

    return {
      items: dedupeClasses(
        snapshots.flatMap((snapshot) => extractClassesFromLinks(snapshot.links, this.client.urlFor("/"))),
      ),
      pagesVisited: snapshots.map((snapshot) => snapshot.url),
      errors,
    };
  }

  async getDeadlines(options: DeadlineOptions): Promise<{
    items: DeadlineItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const discovery = await this.discoverDeadlines(options);
    const now = new Date();
    const cutoff = new Date(now.getTime() + options.daysAhead * 24 * 60 * 60 * 1000);
    const items: DeadlineItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const view = deadlineViewFromUrl(snapshot.url) ?? (options.view === "all" ? "upcoming" : options.view);
      const parsed = extractTasksAndDeadlinesFromText(snapshot.text, snapshot.url, view, snapshot.links, now);
      items.push(...parsed);

      if (parsed.length === 0 && options.path) {
        const page = await this.client.goto(snapshot.url);
        const raw = await extractRawItems(page, "deadline");
        items.push(...toDeadlineItems(raw, snapshot.url, now));
      }
    }

    const filtered = dedupeDeadlines(items)
      .filter((item) => {
        if (!options.includeCompleted && item.status && /submitted|completed/i.test(item.status)) {
          return false;
        }

        if (!item.dueAt) {
          return true;
        }

        const due = new Date(item.dueAt);
        return Number.isNaN(due.getTime()) || due <= cutoff;
      })
      .sort((a, b) => {
        const aTime = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        const bTime = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        return aTime - bTime;
      })
      .slice(0, options.maxItems);

    return {
      items: filtered,
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async getGrades(options: GradeOptions): Promise<{
    items: GradeItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const discovery = await this.discover("grade", options.path);
    const items: GradeItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      const raw = await extractRawItems(page, "grade");
      items.push(...toGradeItems(raw, snapshot.url));
    }

    return {
      items: dedupeGrades(items).slice(0, options.maxItems),
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async getGpa(options: GradeOptions): Promise<{
    summary: GpaSummary;
    grades: GradeItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const discovery = await this.discover("grade", options.path);
    const items: GradeItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      const raw = await extractRawItems(page, "grade");
      items.push(...toGradeItems(raw, snapshot.url));
    }

    const grades = dedupeGrades(items).slice(0, options.maxItems);
    const summary = computeGpaSummary(
      discovery.snapshots.map((snapshot) => snapshot.text),
      grades,
    );
    if (summary.explicitGpa === undefined) {
      throw new Error("No explicit GPA found on ManageBac pages. GPA estimation is disabled.");
    }

    return {
      summary,
      grades,
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async getAnnouncements(options: AnnouncementOptions): Promise<{
    items: AnnouncementItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const discovery = await this.discover("announcement", options.path);
    const items: AnnouncementItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      const raw = await extractRawItems(page, "announcement");
      items.push(...toAnnouncementItems(raw, snapshot.url));
    }

    return {
      items: dedupeAnnouncements(items).slice(0, options.maxItems),
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async getClassResources(options: ClassResourceOptions): Promise<{
    class: ClassSummary;
    items: ResourceItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const target = await this.resolveClass(options);
    const discovery = await this.discoverClass("resource", target);
    const items: ResourceItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      items.push(...(await extractResourceLinks(page, snapshot.url, target.name)));
    }

    return {
      class: target,
      items: dedupeResources(items).slice(0, options.maxItems),
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async downloadFile(url: string, maxBytes: number): Promise<DownloadedFile> {
    await this.client.ensureLoggedIn();
    const response = await this.client.fetchAuthenticated(url);

    if (!response.ok()) {
      throw new Error(`Failed to download ${url}: HTTP ${response.status()} ${response.statusText()}`);
    }

    const body = await response.body();
    const truncated = body.byteLength > maxBytes;
    const bytes = truncated ? body.subarray(0, maxBytes) : body;

    const contentDisposition = response.headers()["content-disposition"];
    const dispositionName = contentDisposition?.match(/filename\*?=(?:UTF-8'')?"?([^";\n]+)"?/i)?.[1];
    const urlName = url.split("/").pop()?.split("?")[0];
    const fileName = decodeURIComponent(dispositionName || urlName || "download");

    return {
      fileName,
      contentType: response.headers()["content-type"] ?? "application/octet-stream",
      byteLength: body.byteLength,
      base64: bytes.toString("base64"),
      truncated,
      sourceUrl: url,
    };
  }

  async getClassDeadlines(options: ClassDeadlineOptions): Promise<{
    class: ClassSummary;
    items: DeadlineItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const target = await this.resolveClass(options);
    const discovery = await this.discoverClass("deadline", target);
    const now = new Date();
    const cutoff = new Date(now.getTime() + options.daysAhead * 24 * 60 * 60 * 1000);
    const items: DeadlineItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      const raw = await extractRawItems(page, "deadline");
      items.push(...toDeadlineItems(raw, snapshot.url, now).map((item) => ({ ...item, course: item.course ?? target.name })));
      items.push(...extractAllTasksDeadlinesFromText(snapshot.text, snapshot.url, target.name, now));
    }

    const filtered = dedupeDeadlines(items)
      .filter((item) => {
        if (!options.includeCompleted && item.status && /submitted|completed/i.test(item.status)) {
          return false;
        }

        if (!item.dueAt) {
          return true;
        }

        const due = new Date(item.dueAt);
        return Number.isNaN(due.getTime()) || due <= cutoff;
      })
      .sort((a, b) => {
        const aTime = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        const bTime = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        return aTime - bTime;
      })
      .slice(0, options.maxItems);

    return {
      class: target,
      items: filtered,
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async getClassGrades(options: ClassGradeOptions): Promise<{
    class: ClassSummary;
    items: GradeItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const target = await this.resolveClass(options);
    const discovery = await this.discoverClass("grade", target);
    const items: GradeItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      const raw = await extractRawItems(page, "grade");
      items.push(...toGradeItems(raw, snapshot.url).map((item) => ({ ...item, course: item.course ?? target.name })));

      if (/\/core_tasks\//.test(snapshot.url)) {
        const taskTitle = taskTitleFromText(snapshot.text);
        const criterionItems = extractCriterionScoresFromText(snapshot.text, snapshot.url, taskTitle)
          .map((item) => ({ ...item, course: target.name }));
        items.push(...criterionItems);
      }
    }

    return {
      class: target,
      items: dedupeGrades(items).slice(0, options.maxItems),
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async getClassGpa(options: ClassGradeOptions): Promise<{
    class: ClassSummary;
    summary: GpaSummary;
    grades: GradeItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const target = await this.resolveClass(options);
    const discovery = await this.discoverClass("grade", target);
    const items: GradeItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      const raw = await extractRawItems(page, "grade");
      items.push(...toGradeItems(raw, snapshot.url).map((item) => ({ ...item, course: item.course ?? target.name })));
    }

    const grades = dedupeGrades(items).slice(0, options.maxItems);
    const summary = computeGpaSummary(
      discovery.snapshots.map((snapshot) => snapshot.text),
      grades,
    );
    if (summary.explicitGpa === undefined) {
      throw new Error(`No explicit GPA found for class "${target.name}". GPA estimation is disabled.`);
    }

    return {
      class: target,
      summary,
      grades,
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  async getRecentClassGrades(options: RecentClassGradeOptions): Promise<{
    class: ClassSummary;
    items: GradeItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const result = await this.getClassGrades({
      classId: options.classId,
      className: options.className,
      path: options.path,
      maxItems: Math.max(options.limit, 50),
    });

    return {
      ...result,
      items: sortGradesByRecordedAt(result.items).slice(0, options.limit),
    };
  }

  async getClassGradeWeights(options: ClassWeightOptions): Promise<{
    class: ClassSummary;
    items: GradeWeightItem[];
    pagesVisited: string[];
    errors: Array<{ path: string; message: string }>;
  }> {
    const target = await this.resolveClass(options);
    const discovery = await this.discoverClass("grade", target);
    const gradeItems: GradeItem[] = [];

    for (const snapshot of discovery.snapshots) {
      const page = await this.client.goto(snapshot.url);
      const raw = await extractRawItems(page, "grade");
      gradeItems.push(...toGradeItems(raw, snapshot.url));
    }

    return {
      class: target,
      items: dedupeWeights(extractGradeWeights(discovery.snapshots, gradeItems)).slice(0, options.maxItems),
      pagesVisited: discovery.snapshots.map((snapshot) => snapshot.url),
      errors: discovery.errors,
    };
  }

  private async discover(kind: DiscoveryKind, pathOverride?: string): Promise<DiscoveryResult> {
    const seeds = pathOverride
      ? [pathOverride]
      : kind === "deadline"
      ? deadlinePathsForView("upcoming")
      : kind === "announcement"
      ? [...ANNOUNCEMENT_SEEDS]
      : [...GRADE_SEEDS];
    return this.crawl(kind, seeds, pathOverride ? 1 : kind === "deadline" ? 12 : 18);
  }

  private async discoverDeadlines(options: DeadlineOptions): Promise<DiscoveryResult> {
    const paths = options.path ? [options.path] : deadlinePathsForView(options.view);
    const snapshots: PageSnapshot[] = [];
    const errors: Array<{ path: string; message: string }> = [];

    for (const path of paths) {
      try {
        snapshots.push(await this.client.snapshot(path));
      } catch (error) {
        errors.push({ path, message: errorMessage(error) });
      }
    }

    return { snapshots, errors };
  }

  private async discoverClass(kind: DiscoveryKind, target: ClassSummary): Promise<DiscoveryResult> {
    const classRoot = classRootFromPath(target.path);
    const seeds = classTargetPaths(target.path, kind);
    return this.crawl(kind, seeds, kind === "deadline" ? 2 : 12, classRoot, kind !== "deadline");
  }

  private async crawl(
    kind: DiscoveryKind,
    seeds: string[],
    maxPages: number,
    restrictToClassRoot?: string,
    followLinks = true,
  ): Promise<DiscoveryResult> {
    const queue = [...seeds];
    const visited = new Set<string>();
    const snapshots: PageSnapshot[] = [];
    const errors: Array<{ path: string; message: string }> = [];

    while (queue.length > 0 && snapshots.length < maxPages) {
      const path = queue.shift();
      if (!path) {
        continue;
      }

      const key = normalizeUrlKey(this.client.urlFor(path));
      if (visited.has(key)) {
        continue;
      }
      visited.add(key);

      try {
        const snapshot = await this.client.snapshot(path);
        snapshots.push(snapshot);

        if (followLinks) {
          for (const link of relevantLinks(snapshot.links, kind, this.client.urlFor("/"))) {
            const url = new URL(link.href);
            if (restrictToClassRoot && !url.pathname.startsWith(restrictToClassRoot)) {
              continue;
            }
            queue.push(url.pathname + url.search);

            for (const variant of classPathVariants(url.pathname, kind)) {
              queue.push(variant);
            }
          }
        }
      } catch (error) {
        errors.push({ path, message: errorMessage(error) });
      }
    }

    return { snapshots, errors };
  }

  async getAssignmentDetails(options: { path?: string; taskId?: string }): Promise<AssignmentDetails> {
    const targetPath = options.path
      ?? (options.taskId ? `/student/core_tasks/${options.taskId}` : undefined);
    if (!targetPath) {
      throw new Error("Provide path (full URL or relative path) or taskId. Use managebac_get_all_deadlines to find href values.");
    }

    const page = await this.client.getPage(targetPath);
    const sourceUrl = page.url();
    return extractAssignmentDetails(page, sourceUrl);
  }

  async submitAssignment(options: {
    path?: string;
    taskId?: string;
    filePath?: string;
    fileBase64?: string;
    fileName?: string;
    textResponse?: string;
    dryRun: boolean;
  }): Promise<SubmissionResult> {
    const targetPath = options.path
      ?? (options.taskId ? `/student/core_tasks/${options.taskId}` : undefined);
    if (!targetPath) {
      throw new Error("Provide path or taskId for the assignment to submit.");
    }

    if (!options.filePath && !options.fileBase64 && !options.textResponse) {
      throw new Error(
        "Provide filePath (absolute path to a file already on this machine), fileBase64 with fileName (for a file sent by the client, e.g. ChatGPT), or textResponse.",
      );
    }

    let filePath = options.filePath;
    let tempDir: string | undefined;
    if (!filePath && options.fileBase64) {
      if (!options.fileName) {
        throw new Error("fileName is required when uploading via fileBase64.");
      }
      const safeName = options.fileName.replace(/[\\/:*?"<>|]/g, "_");
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "managebac-upload-"));
      filePath = path.join(tempDir, safeName);
      await fs.writeFile(filePath, Buffer.from(options.fileBase64, "base64"));
    }

    try {
      const page = await this.client.getPage(targetPath);
      const assignmentUrl = page.url();

      const result = await performSubmission(page, assignmentUrl, {
        filePath,
        textResponse: options.textResponse,
        dryRun: options.dryRun,
      });

      return {
        dryRun: options.dryRun,
        assignmentUrl,
        fileName: result.fileName,
        validated: result.validated,
        message: result.message,
        screenshotBase64: result.screenshotBase64,
      };
    } finally {
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  async getCasInfo(): Promise<ProgramInfo> {
    return this.fetchProgramInfo("cas", CAS_SEEDS);
  }

  async getEeInfo(): Promise<ProgramInfo> {
    return this.fetchProgramInfo("ee", EE_SEEDS);
  }

  private async fetchProgramInfo(kind: "cas" | "ee", seeds: string[]): Promise<ProgramInfo> {
    const notes: string[] = [];
    for (const seedPath of seeds) {
      try {
        const snapshot = await this.client.snapshot(seedPath);
        if (snapshot.text.length < 80 || /404|not found|page not found/i.test(snapshot.text.slice(0, 300))) {
          notes.push(`${seedPath}: page appears empty or missing`);
          continue;
        }
        const page = await this.client.getPage(seedPath);
        const info = await extractProgramInfo(page, snapshot, kind);
        info.notes.push(...notes);
        return info;
      } catch (error) {
        notes.push(`${seedPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const label = kind === "cas" ? "CAS" : "Extended Essay";
    return {
      status: "not_available",
      reflections: [],
      supervisorName: undefined,
      extra: {},
      notes: [
        ...notes,
        `${label} section not yet accessible. This stub will auto-detect it once the DP1 ${label} tab unlocks at term start.`,
      ],
      sourceUrl: undefined,
    };
  }

  private async resolveClass(selector: ClassSelector): Promise<ClassSummary> {
    if (!selector.classId && !selector.className) {
      if (selector.path) {
        const url = new URL(this.client.urlFor(selector.path));
        return {
          id: classIdFromPath(url.pathname),
          name: url.pathname,
          path: url.pathname + url.search,
          href: url.toString(),
          sourceText: selector.path,
        };
      }

      throw new Error("Provide classId, className, or path. Use managebac_get_classes first if you need to discover classes.");
    }

    const classes = (await this.getClasses()).items;
    const normalizedName = selector.className ? normalizeSearchText(selector.className) : undefined;
    const target = classes.find((item) => {
      if (selector.classId && item.id === selector.classId) {
        return true;
      }

      if (!normalizedName) {
        return false;
      }

      const candidate = normalizeSearchText(`${item.name} ${item.sourceText}`);
      return candidate.includes(normalizedName);
    });

    if (target) {
      return target;
    }

    if (selector.path) {
      const url = new URL(this.client.urlFor(selector.path));
      return {
        id: classIdFromPath(url.pathname),
        name: selector.className || selector.classId || url.pathname,
        path: url.pathname + url.search,
        href: url.toString(),
        sourceText: selector.path,
      };
    }

    if (selector.classId) {
      const path = `/student/classes/${selector.classId}`;
      return {
        id: selector.classId,
        name: selector.className || selector.classId,
        path,
        href: this.client.urlFor(path),
        sourceText: selector.classId,
      };
    }

    const available = classes
      .slice(0, 20)
      .map((item) => item.name)
      .join(", ");
    throw new Error(`Class not found for "${selector.className}". Available classes: ${available || "none discovered"}.`);
  }
}

function taskTitleFromText(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/ /g, " ").trim())
    .filter(Boolean);
  const skip = /^(skip to|close|international school|quick add|notifications|accounts|my workspace|ib manager|classes|groups|explore|faria|browse all|overview|class stream|units|tasks|calendar|discussions|files|more|task details|feedback studio)/i;
  const stop = /^(summative|formative|submitted|pending|not assessed|late|missing|overdue|due date|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;
  for (const line of lines) {
    if (skip.test(line) || line.length < 3 || line.length > 160 || !/[a-zA-Z]/.test(line)) {
      continue;
    }
    if (stop.test(line)) {
      break;
    }
    return line;
  }
  return "Task";
}

function extractClassesFromLinks(links: LinkSummary[], baseUrl: string): ClassSummary[] {
  const base = new URL(baseUrl);
  return links
    .map((link) => {
      const url = safeUrl(link.href);
      if (!url || url.origin !== base.origin) {
        return undefined;
      }

      const id = classIdFromPath(url.pathname);
      const looksLikeClass =
        id !== undefined || /\b(class|classes|course|subject|lesson|unit)\b/i.test(`${link.text} ${url.pathname}`);
      if (!looksLikeClass) {
        return undefined;
      }

      const name = cleanClassName(link.text);
      if (!name || name.length < 2 || name.length > 160 || /^(classes?|courses?|subjects?)$/i.test(name)) {
        return undefined;
      }

      return {
        ...(id ? { id } : {}),
        name,
        path: url.pathname + url.search,
        href: url.toString(),
        sourceText: link.text,
      };
    })
    .filter((item): item is ClassSummary => item !== undefined);
}

function relevantLinks(links: LinkSummary[], kind: DiscoveryKind, baseUrl: string): LinkSummary[] {
  const base = new URL(baseUrl);
  const pattern =
    kind === "deadline"
      ? /\b(task|tasks|unit|units|deadline|assignment|assessment|calendar|upcoming|todo|class|course|view all tasks)\b/i
      : kind === "resource"
      ? /\b(resource|resources|material|materials|classwork|file|files|download|document|class|course|unit)\b/i
      : kind === "announcement"
      ? /\b(announcement|announcements|notice|notices|bulletin|news|class|course)\b/i
      : /\b(grade|score|mark|report|transcript|class|course|task|unit|assessment|result)\b/i;

  return links.filter((link) => {
    const url = safeUrl(link.href);
    if (!url || url.origin !== base.origin) {
      return false;
    }

    if (kind === "grade" && /\/core_tasks\/\d+/.test(url.pathname)) {
      return true;
    }

    return pattern.test(`${link.text} ${url.pathname}`);
  });
}

function classPathVariants(pathname: string, kind: DiscoveryKind): string[] {
  const match = pathname.match(/^(.*\/classes\/\d+)(?:\/.*)?$/);
  if (!match) {
    return [];
  }

  const classRoot = match[1];
  if (kind === "deadline") {
    return [`${classRoot}/units`, `${classRoot}/core_tasks`];
  }
  if (kind === "resource") {
    return [`${classRoot}/resources`, `${classRoot}/classwork`, `${classRoot}/units`, `${classRoot}/files`];
  }
  if (kind === "announcement") {
    return [`${classRoot}/announcements`];
  }
  return [`${classRoot}/grades`, `${classRoot}/reports`, `${classRoot}/core_tasks`];
}

function classTargetPaths(path: string, kind: DiscoveryKind): string[] {
  const url = safeUrl(path);
  const pathname = url ? url.pathname : path.split("?")[0];
  const search = url ? url.search : path.includes("?") ? `?${path.split("?").slice(1).join("?")}` : "";
  const root = classRootFromPath(pathname);
  const variants =
    kind === "deadline"
      ? [
          `${root}/units`,
          `${root}/core_tasks`,
        ]
      : kind === "resource"
      ? [
          `${root}/resources`,
          `${root}/classwork`,
          `${root}/materials`,
          `${root}/units`,
          `${root}/files`,
        ]
      : kind === "announcement"
      ? [
          `${root}/announcements`,
          `${root}/notices`,
        ]
      : [
          `${root}/grades`,
          `${root}/reports`,
          `${root}/transcript`,
          `${root}/core_tasks`,
          `${root}/tasks-and-units`,
          `${root}/assignments`,
          `${root}/assessments`,
        ];

  return dedupeStrings([...variants, pathname + search, root]);
}

function classRootFromPath(pathname: string): string {
  const cleanPathname = pathname.split("?")[0];
  const match = cleanPathname.match(/^(.*\/classes\/\d+)(?:\/.*)?$/);
  return match ? match[1] : cleanPathname;
}

function classIdFromPath(pathname: string): string | undefined {
  return pathname.split("?")[0].match(/\/classes\/(\d+)/)?.[1];
}

function dedupeClasses(items: ClassSummary[]): ClassSummary[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = (item.id ? `id:${item.id}` : `path:${item.path}`).toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function sortGradesByRecordedAt(items: GradeItem[]): GradeItem[] {
  return [...items].sort((a, b) => {
    const aTime = a.recordedAt ? new Date(a.recordedAt).getTime() : 0;
    const bTime = b.recordedAt ? new Date(b.recordedAt).getTime() : 0;
    return bTime - aTime;
  });
}

function extractGradeWeights(snapshots: PageSnapshot[], grades: GradeItem[]): GradeWeightItem[] {
  const fromGrades = grades
    .filter((grade) => grade.weightText)
    .map((grade) => ({
      category: grade.title,
      weightText: grade.weightText ?? "",
      value: percentValue(grade.weightText),
      sourceUrl: grade.sourceUrl,
      rawText: grade.rawText,
    }));

  const fromPages = snapshots.flatMap((snapshot) =>
    snapshot.text
      .split(/\r?\n/)
      .map((line) => cleanLine(line))
      .filter((line) => line.length >= 4 && line.length <= 240)
      .map((line) => weightFromLine(line, snapshot.url))
      .filter((item): item is GradeWeightItem => item !== undefined),
  );

  return [...fromGrades, ...fromPages];
}

function weightFromLine(line: string, sourceUrl: string): GradeWeightItem | undefined {
  const hasWeightKeyword = /\b(weight|weighting|category|categories)\b|占比|权重|比例|类别|分类/i.test(line);
  const percent = line.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  if (!hasWeightKeyword || !percent) {
    return undefined;
  }

  const category = line
    .replace(/(\d{1,3}(?:\.\d+)?)\s*%.*$/, "")
    .replace(/\b(weight|weighting|category|categories)\b|占比|权重|比例|类别|分类/gi, "")
    .replace(/[:：=\-–—|]+/g, " ")
    .trim();

  return {
    category: category || "Weight",
    weightText: percent[0],
    value: Number.parseFloat(percent[1]),
    sourceUrl,
    rawText: line,
  };
}

function dedupeWeights(items: GradeWeightItem[]): GradeWeightItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.category}|${item.weightText}|${item.sourceUrl}`.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function percentValue(value?: string): number | undefined {
  const match = value?.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  return match ? Number.parseFloat(match[1]) : undefined;
}

function cleanClassName(value: string): string {
  return cleanLine(value)
    .replace(/\b(view|open|go to|class|course)\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function cleanLine(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
}

function normalizeSearchText(value: string): string {
  return cleanLine(value).toLowerCase();
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (!value || seen.has(value)) {
      return false;
    }
    seen.add(value);
    return true;
  });
}

function deadlinePathsForView(view: DeadlineView): string[] {
  const views: ConcreteDeadlineView[] = view === "all" ? ["upcoming", "past", "overdue"] : [view];
  return views.map((item) => `${TASKS_AND_DEADLINES_PATH}?view=${item}`);
}

function deadlineViewFromUrl(value: string): ConcreteDeadlineView | undefined {
  const view = new URL(value).searchParams.get("view");
  return view === "upcoming" || view === "past" || view === "overdue" ? view : undefined;
}

function safeUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function normalizeUrlKey(value: string): string {
  const url = new URL(value);
  url.hash = "";
  return url.toString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
