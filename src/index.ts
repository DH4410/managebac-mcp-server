#!/usr/bin/env node
import { createServer as createHttpServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as z from "zod/v4";
import { loadConfig } from "./config.js";
import { ManageBacWebClient } from "./managebacWebClient.js";
import { getRuntimeInfo, runtimeBanner } from "./runtimeInfo.js";
import { ManageBacService } from "./service.js";

const config = loadConfigOrExit();
const client = new ManageBacWebClient(config);
const service = new ManageBacService(client);
let queue: Promise<void> = Promise.resolve();

const server = new McpServer({
  name: "managebac-mcp",
  version: "1.0.0",
});

type SlimProfile = "items" | "gpa" | "resources";

server.registerTool(
  "managebac_check_session",
  {
    description: "Confirm that the current ManageBac session can read the student homepage.",
    inputSchema: {},
  },
  async () => runTool(() => service.checkSession()),
);

server.registerTool(
  "managebac_runtime_info",
  {
    description:
      "Show the live MCP server process, build, login mode, and storage-state path. Useful for detecting stale processes.",
    inputSchema: {},
  },
  async () => runTool(async () => getRuntimeInfo(config)),
);

server.registerTool(
  "managebac_get_classes",
  {
    description: "Get the ManageBac class/course list visible to the logged-in student.",
    inputSchema: {},
  },
  async () => runTool(() => service.getClasses()),
);

server.registerTool(
  "managebac_get_all_deadlines",
  {
    description: "Get ManageBac Tasks & Deadlines from the student homepage: upcoming, past, overdue, or all.",
    inputSchema: {
      view: z
        .enum(["upcoming", "past", "overdue", "all"])
        .optional()
        .describe("Which Tasks & Deadlines tab to read. Defaults to upcoming."),
      daysAhead: z.number().int().min(1).max(366).optional().describe("How many days ahead to include. Defaults to 30."),
      includeCompleted: z
        .boolean()
        .optional()
        .describe("Include submitted/completed tasks. Defaults to true for past/all, otherwise false."),
      maxItems: z.number().int().min(1).max(200).optional().describe("Maximum items to return. Defaults to 50."),
    },
  },
  async ({ view, daysAhead, includeCompleted, maxItems }) => {
    const selectedView = view ?? "upcoming";
    return runTool(
      () =>
        service.getDeadlines({
          view: selectedView,
          daysAhead: daysAhead ?? 30,
          includeCompleted: includeCompleted ?? (selectedView === "past" || selectedView === "all"),
          maxItems: maxItems ?? 50,
        }),
      { slim: "items" },
    );
  },
);

server.registerTool(
  "managebac_get_class_deadlines",
  {
    description: "Get upcoming DDL/deadlines for one ManageBac class/course.",
    inputSchema: {
      classId: z.string().optional().describe("ManageBac class id, usually found in /classes/{id}."),
      className: z.string().optional().describe("Class/course name substring. Use managebac_get_classes first if unsure."),
      path: z.string().optional().describe("Direct class path or URL, e.g. /student/classes/123/core/tasks."),
      daysAhead: z.number().int().min(1).max(366).optional().describe("How many days ahead to include. Defaults to 30."),
      includeCompleted: z.boolean().optional().describe("Include submitted/completed tasks. Defaults to false."),
      maxItems: z.number().int().min(1).max(200).optional().describe("Maximum items to return. Defaults to 50."),
    },
  },
  async ({ classId, className, path, daysAhead, includeCompleted, maxItems }) =>
    runTool(
      () =>
        service.getClassDeadlines({
          classId,
          className,
          path,
          view: "upcoming",
          daysAhead: daysAhead ?? 30,
          includeCompleted: includeCompleted ?? false,
          maxItems: maxItems ?? 50,
        }),
      { slim: "items" },
    ),
);

server.registerTool(
  "managebac_get_grades",
  {
    description: "Get grade/score-like items from ManageBac class, task, report, and transcript pages.",
    inputSchema: {
      maxItems: z.number().int().min(1).max(300).optional().describe("Maximum grade items to return. Defaults to 50."),
      path: z
        .string()
        .optional()
        .describe("Optional ManageBac path or URL to scrape instead of automatic discovery."),
    },
  },
  async ({ maxItems, path }) =>
    runTool(
      () =>
        service.getGrades({
          maxItems: maxItems ?? 50,
          path,
        }),
      { slim: "items" },
    ),
);

server.registerTool(
  "managebac_get_class_grades",
  {
    description: "Get grade/score-like items for one ManageBac class/course.",
    inputSchema: {
      classId: z.string().optional().describe("ManageBac class id, usually found in /classes/{id}."),
      className: z.string().optional().describe("Class/course name substring. Use managebac_get_classes first if unsure."),
      path: z.string().optional().describe("Direct class path or URL."),
      maxItems: z.number().int().min(1).max(300).optional().describe("Maximum grade items to return. Defaults to 50."),
    },
  },
  async ({ classId, className, path, maxItems }) =>
    runTool(
      () =>
        service.getClassGrades({
          classId,
          className,
          path,
          maxItems: maxItems ?? 50,
        }),
      { slim: "items" },
    ),
);

server.registerTool(
  "managebac_get_gpa",
  {
    description: "Read explicit GPA from ManageBac. Returns an error when no explicit GPA is visible.",
    inputSchema: {
      maxItems: z.number().int().min(1).max(300).optional().describe("Maximum grade items to use internally. Defaults to 50."),
      path: z
        .string()
        .optional()
        .describe("Optional ManageBac path or URL to scrape instead of automatic discovery."),
    },
  },
  async ({ maxItems, path }) =>
    runTool(
      () =>
        service.getGpa({
          maxItems: maxItems ?? 50,
          path,
        }),
      { slim: "gpa" },
    ),
);

server.registerTool(
  "managebac_get_class_gpa",
  {
    description: "Read explicit GPA for one ManageBac class. Returns an error when no explicit GPA is visible.",
    inputSchema: {
      classId: z.string().optional().describe("ManageBac class id, usually found in /classes/{id}."),
      className: z.string().optional().describe("Class/course name substring. Use managebac_get_classes first if unsure."),
      path: z.string().optional().describe("Direct class path or URL."),
      maxItems: z.number().int().min(1).max(300).optional().describe("Maximum grade items to use internally. Defaults to 50."),
    },
  },
  async ({ classId, className, path, maxItems }) =>
    runTool(
      () =>
        service.getClassGpa({
          classId,
          className,
          path,
          maxItems: maxItems ?? 50,
        }),
      { slim: "gpa" },
    ),
);

server.registerTool(
  "managebac_get_recent_class_grades",
  {
    description: "Get the latest N grade/score-like entries for one ManageBac class/course.",
    inputSchema: {
      classId: z.string().optional().describe("ManageBac class id, usually found in /classes/{id}."),
      className: z.string().optional().describe("Class/course name substring. Use managebac_get_classes first if unsure."),
      path: z.string().optional().describe("Direct class path or URL."),
      limit: z.number().int().min(1).max(100).optional().describe("Number of recent grade items to return. Defaults to 10."),
    },
  },
  async ({ classId, className, path, limit }) =>
    runTool(
      () =>
        service.getRecentClassGrades({
          classId,
          className,
          path,
          limit: limit ?? 10,
        }),
      { slim: "items" },
    ),
);

server.registerTool(
  "managebac_get_class_grade_weights",
  {
    description: "Read grade category weights/proportions for one ManageBac class/course when visible on the page.",
    inputSchema: {
      classId: z.string().optional().describe("ManageBac class id, usually found in /classes/{id}."),
      className: z.string().optional().describe("Class/course name substring. Use managebac_get_classes first if unsure."),
      path: z.string().optional().describe("Direct class path or URL."),
      maxItems: z.number().int().min(1).max(100).optional().describe("Maximum weight items to return. Defaults to 50."),
    },
  },
  async ({ classId, className, path, maxItems }) =>
    runTool(
      () =>
        service.getClassGradeWeights({
          classId,
          className,
          path,
          maxItems: maxItems ?? 50,
        }),
      { slim: "items" },
    ),
);

server.registerTool(
  "managebac_get_announcements",
  {
    description:
      "Get announcements/notices posted on ManageBac (school-wide and class pages). Best-effort: if results look thin, use managebac_list_links or managebac_debug_snapshot to find the right announcements page and pass it as path.",
    inputSchema: {
      maxItems: z.number().int().min(1).max(200).optional().describe("Maximum announcements to return. Defaults to 30."),
      path: z
        .string()
        .optional()
        .describe("Optional ManageBac path or URL to scrape instead of automatic discovery."),
    },
  },
  async ({ maxItems, path }) =>
    runTool(
      () =>
        service.getAnnouncements({
          maxItems: maxItems ?? 30,
          path,
        }),
      { slim: "items" },
    ),
);

server.registerTool(
  "managebac_get_class_resources",
  {
    description:
      "List downloadable files/resources (classwork, materials) for one ManageBac class. Returns title + href for each file; pass an href to managebac_download_file to fetch its contents. Best-effort: if results look thin, use managebac_list_links on the class page to find the right resources tab and pass it as path.",
    inputSchema: {
      classId: z.string().optional().describe("ManageBac class id, usually found in /classes/{id}."),
      className: z.string().optional().describe("Class/course name substring. Use managebac_get_classes first if unsure."),
      path: z.string().optional().describe("Direct class path or URL."),
      maxItems: z.number().int().min(1).max(200).optional().describe("Maximum resource items to return. Defaults to 50."),
    },
  },
  async ({ classId, className, path, maxItems }) =>
    runTool(
      () =>
        service.getClassResources({
          classId,
          className,
          path,
          maxItems: maxItems ?? 50,
        }),
      { slim: "resources" },
    ),
);

server.registerTool(
  "managebac_download_file",
  {
    description:
      "Download a file from ManageBac (an attachment or resource href, e.g. from managebac_get_assignment_details or managebac_get_class_resources) using the authenticated session, and return its bytes as base64.",
    inputSchema: {
      url: z.string().describe("Full URL or path to the file, from an attachment/resource href."),
      maxBytes: z
        .number()
        .int()
        .min(1024)
        .max(20_000_000)
        .optional()
        .describe("Maximum bytes to return before truncating. Defaults to 8,000,000 (~8MB)."),
    },
  },
  async ({ url, maxBytes }) => {
    return serialize(async () => {
      try {
        const result = await service.downloadFile(url, maxBytes ?? 8_000_000);
        return {
          content: [
            { type: "text" as const, text: JSON.stringify({ fileName: result.fileName, contentType: result.contentType, byteLength: result.byteLength, truncated: result.truncated, sourceUrl: result.sourceUrl }) },
            { type: "resource" as const, resource: { uri: result.sourceUrl, mimeType: result.contentType, blob: result.base64 } },
          ],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { isError: true as const, content: [{ type: "text" as const, text: message }] };
      }
    });
  },
);

server.registerTool(
  "managebac_list_links",
  {
    description: "List links visible on an authenticated ManageBac page. Useful for finding exact class/task paths.",
    inputSchema: {
      path: z.string().optional().describe("ManageBac path or URL. Defaults to /."),
      match: z.string().optional().describe("Optional case-insensitive substring filter for link text or URL."),
    },
  },
  async ({ path, match }) => runTool(() => service.listLinks(path ?? "/", match)),
);

server.registerTool(
  "managebac_debug_snapshot",
  {
    description:
      "Return the text and links from an authenticated ManageBac page for debugging extractors. Text is truncated by maxChars.",
    inputSchema: {
      path: z.string().optional().describe("ManageBac path or URL. Defaults to /."),
      maxChars: z.number().int().min(500).max(50_000).optional().describe("Maximum text characters. Defaults to 8000."),
    },
  },
  async ({ path, maxChars }) => runTool(() => service.debugSnapshot(path ?? "/", maxChars ?? 8_000)),
);

server.registerTool(
  "managebac_get_assignment_details",
  {
    description:
      "Navigate to a ManageBac assignment/task page and extract full rubric, teacher instructions, and attached files. Use the href from managebac_get_all_deadlines or managebac_get_class_deadlines as path.",
    inputSchema: {
      path: z
        .string()
        .optional()
        .describe("Full URL or relative path to the assignment page, e.g. /student/classes/123/core/tasks/456."),
      taskId: z.string().optional().describe("ManageBac core_task ID if you have it (found in deadline hrefs)."),
    },
  },
  async ({ path, taskId }) =>
    runTool(() => service.getAssignmentDetails({ path, taskId })),
);

server.registerTool(
  "managebac_submit_assignment",
  {
    description:
      "Attach a file or text response to a ManageBac assignment. Always defaults to dryRun: true — set dryRun: false only after reviewing the screenshot preview returned by the dry run. To upload a file from a client that has no filesystem access to this machine (e.g. ChatGPT), send fileBase64 + fileName instead of filePath.",
    inputSchema: {
      path: z
        .string()
        .optional()
        .describe("Full URL or relative path to the assignment page."),
      taskId: z.string().optional().describe("ManageBac core_task ID."),
      filePath: z
        .string()
        .optional()
        .describe("Absolute path to a file already on this machine (e.g. C:/Users/you/essay.pdf)."),
      fileBase64: z
        .string()
        .optional()
        .describe("Base64-encoded file content to upload. Use this (with fileName) instead of filePath when the caller can't reference a path on this machine."),
      fileName: z.string().optional().describe("File name to use with fileBase64, including extension (e.g. essay.pdf)."),
      textResponse: z.string().optional().describe("Text/comment to enter in the submission text area."),
      dryRun: z
        .boolean()
        .optional()
        .describe("true (default): attach file and screenshot the modal without clicking Submit. false: complete the real submission."),
    },
  },
  async ({ path, taskId, filePath, fileBase64, fileName, textResponse, dryRun }) => {
    const isDryRun = dryRun ?? true;
    return serialize(async () => {
      try {
        const result = await service.submitAssignment({ path, taskId, filePath, fileBase64, fileName, textResponse, dryRun: isDryRun });
        const { screenshotBase64, ...rest } = result;
        const content: Array<
          { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
        > = [{ type: "text" as const, text: JSON.stringify(rest) }];
        if (screenshotBase64) {
          content.push({ type: "image" as const, data: screenshotBase64, mimeType: "image/png" });
        }
        return { content };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { isError: true as const, content: [{ type: "text" as const, text: message }] };
      }
    });
  },
);

server.registerTool(
  "managebac_get_cas_info",
  {
    description:
      "Read CAS (Creativity Activity Service) reflections, status, and supervisor from ManageBac. Returns not_available with guidance if the CAS tab has not yet unlocked for the account.",
    inputSchema: {},
  },
  async () => runTool(() => service.getCasInfo()),
);

server.registerTool(
  "managebac_get_ee_info",
  {
    description:
      "Read Extended Essay title, subject, word count, reflections, and supervisor from ManageBac. Returns not_available with guidance if the EE tab has not yet unlocked for the account.",
    inputSchema: {},
  },
  async () => runTool(() => service.getEeInfo()),
);

async function runTool<T>(operation: () => Promise<T>, options: { slim?: SlimProfile } = {}) {
  return serialize(async () => {
    try {
      const data = await operation();
      const structuredContent = toStructuredContent(data, options.slim);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(structuredContent),
          },
        ],
        structuredContent,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        isError: true as const,
        content: [
          {
            type: "text" as const,
            text: message,
          },
        ],
      };
    }
  });
}

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.then(operation, operation);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function toStructuredContent(value: unknown, slim?: SlimProfile): Record<string, unknown> {
  const normalized = slim ? sanitizeForSlim(value, slim) : value;

  if (normalized && typeof normalized === "object" && !Array.isArray(normalized)) {
    return JSON.parse(JSON.stringify(normalized)) as Record<string, unknown>;
  }

  return { value: normalized };
}

function sanitizeForSlim(value: unknown, slim: SlimProfile): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForSlim(item, slim));
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const stripKeys = slim === "resources" ? ["rawText", "sourceUrl", "pagesVisited"] : ["rawText", "href", "sourceUrl", "pagesVisited"];
    if (stripKeys.includes(key)) {
      continue;
    }

    if (slim === "gpa" && key === "grades") {
      continue;
    }

    result[key] = sanitizeForSlim(child, slim);
  }

  return result;
}

function loadConfigOrExit() {
  try {
    return loadConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

async function main(): Promise<void> {
  console.error(runtimeBanner(config));

  const transportMode = (process.env.MCP_TRANSPORT || "stdio").trim().toLowerCase();
  if (transportMode === "http") {
    await startHttpServer();
    return;
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`managebac-mcp connected (stdio) pid=${process.pid}`);
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

async function startHttpServer(): Promise<void> {
  const token = process.env.MCP_HTTP_TOKEN?.trim();
  if (!token) {
    throw new Error(
      "MCP_TRANSPORT=http requires MCP_HTTP_TOKEN to be set. Pick a long random value and keep it secret " +
        "— anyone with it can read your ManageBac data through this server.",
    );
  }

  const parsedPort = Number.parseInt(process.env.MCP_HTTP_PORT ?? "", 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3939;

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);

  const httpServer = createHttpServer((req, res) => {
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }

    const expected = `Bearer ${token}`;
    const actual = req.headers.authorization ?? "";
    if (!safeEqual(actual, expected)) {
      res.writeHead(401, { "content-type": "application/json" }).end(
        JSON.stringify({ error: "Unauthorized" }),
      );
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" }).end(
        JSON.stringify({ error: "Method not allowed. Use POST /mcp." }),
      );
      return;
    }

    transport.handleRequest(req, res).catch((error) => {
      console.error("Error handling MCP request:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" }).end(
          JSON.stringify({ error: "Internal server error" }),
        );
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, () => {
      httpServer.removeListener("error", reject);
      resolve();
    });
  });

  console.error(`managebac-mcp connected (http) pid=${process.pid} port=${port} path=/mcp`);
}

process.on("SIGINT", () => {
  client.close().finally(() => process.exit(0));
});

process.on("SIGTERM", () => {
  client.close().finally(() => process.exit(0));
});

main().catch((error) => {
  console.error("managebac-mcp failed to start:", error);
  process.exit(1);
});
