#!/usr/bin/env tsx
/**
 * Diagnostic runner for managebac-mcp.
 * Usage: npm run test-tools
 * Requires MANAGEBAC_BASE_URL and a valid .managebac/storage-state.json
 */
import { loadConfig } from "../src/config.js";
import { ManageBacWebClient } from "../src/managebacWebClient.js";
import { ManageBacService } from "../src/service.js";

type Result = { tool: string; status: "pass" | "fail" | "skip"; detail: string };

async function run(): Promise<void> {
  const results: Result[] = [];

  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (error) {
    console.error("Config error:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const client = new ManageBacWebClient(config);
  const service = new ManageBacService(client);

  async function test(tool: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      const data = await fn();
      const preview = JSON.stringify(data).slice(0, 200);
      results.push({ tool, status: "pass", detail: preview });
      console.log(`  ✓ ${tool}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      results.push({ tool, status: "fail", detail: msg.slice(0, 200) });
      console.log(`  ✗ ${tool}: ${msg.slice(0, 120)}`);
    }
  }

  console.log("\n=== managebac-mcp diagnostic ===\n");
  console.log(`Base URL   : ${config.baseUrl}`);
  console.log(`Login mode : ${config.loginMode}`);
  console.log(`Session    : ${config.storageStatePath}`);
  console.log("");

  console.log("── Session ──");
  await test("managebac_check_session", () => service.checkSession());

  console.log("\n── Classes ──");
  let firstClassPath: string | undefined;
  let firstDeadlineHref: string | undefined;

  await test("managebac_get_classes", async () => {
    const result = await service.getClasses();
    if (result.items.length > 0) {
      firstClassPath = result.items[0].path;
      console.log(`    Found ${result.items.length} class(es). First: ${result.items[0].name}`);
    } else {
      console.log("    No classes found — check that the session is valid.");
    }
    return { count: result.items.length, sample: result.items.slice(0, 3).map((c) => c.name) };
  });

  console.log("\n── Deadlines ──");
  await test("managebac_get_all_deadlines (upcoming)", async () => {
    const result = await service.getDeadlines({ view: "upcoming", daysAhead: 30, includeCompleted: false, maxItems: 10 });
    if (result.items.length > 0) {
      firstDeadlineHref = result.items[0].href;
      console.log(`    ${result.items.length} upcoming deadline(s). First: "${result.items[0].title}"`);
    }
    return { count: result.items.length };
  });

  if (firstClassPath) {
    await test("managebac_get_class_deadlines", async () => {
      const result = await service.getClassDeadlines({
        path: firstClassPath!,
        view: "upcoming",
        daysAhead: 60,
        includeCompleted: false,
        maxItems: 5,
      });
      return { count: result.items.length };
    });
  }

  console.log("\n── Grades ──");
  await test("managebac_get_grades", async () => {
    const result = await service.getGrades({ maxItems: 5 });
    console.log(`    ${result.items.length} grade item(s) found.`);
    return { count: result.items.length };
  });

  if (firstClassPath) {
    await test("managebac_get_class_grades", async () => {
      const result = await service.getClassGrades({ path: firstClassPath!, maxItems: 5 });
      return { count: result.items.length };
    });
  }

  console.log("\n── Assignment Details (new tool) ──");
  if (firstDeadlineHref) {
    await test("managebac_get_assignment_details", async () => {
      const result = await service.getAssignmentDetails({ path: firstDeadlineHref! });
      console.log(`    Title: "${result.title}" | Rubric rows: ${result.rubric.length} | Attachments: ${result.attachments.length}`);
      return {
        title: result.title,
        rubricRows: result.rubric.length,
        attachments: result.attachments.length,
        hasInstructions: result.instructions.length > 0,
      };
    });
  } else {
    results.push({ tool: "managebac_get_assignment_details", status: "skip", detail: "No deadline href available to test with" });
    console.log("  - managebac_get_assignment_details: skipped (no deadline found to test with)");
  }

  console.log("\n── Program Info Stubs (new tools) ──");
  await test("managebac_get_cas_info", async () => {
    const result = await service.getCasInfo();
    console.log(`    CAS status: ${result.status}`);
    return { status: result.status, reflections: result.reflections.length };
  });

  await test("managebac_get_ee_info", async () => {
    const result = await service.getEeInfo();
    console.log(`    EE status: ${result.status}`);
    return { status: result.status, reflections: result.reflections.length };
  });

  console.log("\n── Links Debug ──");
  await test("managebac_list_links", async () => {
    const result = await service.listLinks("/student/home", "class");
    return { linkCount: result.links.length };
  });

  console.log("\n═══════════════════════════════════");
  const passes = results.filter((r) => r.status === "pass").length;
  const fails = results.filter((r) => r.status === "fail").length;
  const skips = results.filter((r) => r.status === "skip").length;
  console.log(`Results: ${passes} passed, ${fails} failed, ${skips} skipped\n`);

  if (fails > 0) {
    console.log("Failed tools:");
    for (const r of results.filter((r) => r.status === "fail")) {
      console.log(`  ✗ ${r.tool}: ${r.detail}`);
    }
    console.log("");
  }

  await client.close().catch(() => undefined);
  process.exit(fails > 0 ? 1 : 0);
}

run().catch((error) => {
  console.error("Diagnostic runner crashed:", error);
  process.exit(1);
});
