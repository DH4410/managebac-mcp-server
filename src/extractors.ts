import { Page } from "playwright";
import * as chrono from "chrono-node";
import {
  AnnouncementItem,
  AssignmentDetails,
  AttachmentSummary,
  DeadlineItem,
  GpaSummary,
  GradeItem,
  LinkSummary,
  ProgramInfo,
  ProgramReflection,
  RawExtractedItem,
  ResourceItem,
  RubricCriterion,
} from "./types.js";

type ItemKind = "deadline" | "grade" | "announcement";
type DeadlineCategory = NonNullable<DeadlineItem["category"]>;

export async function extractRawItems(page: Page, kind: ItemKind): Promise<RawExtractedItem[]> {
  return page.evaluate((itemKind) => {
    const deadlineKeywords =
      /\b(task|deadline|due|assignment|assessment|event|submit|submitted|missing|overdue|upcoming|today|tomorrow)\b/i;
    const gradeKeywords =
      /\b(grade|score|mark|points?|rubric|criteria|criterion|achievement|percent|percentage|gpa|term|semester)\b/i;
    const announcementKeywords =
      /\b(announcement|notice|bulletin|posted|news|update|reminder|message)\b/i;
    const dateish =
      /\b(today|tomorrow|yesterday|mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{4}[/-]\d{1,2}[/-]\d{1,2})\b/i;
    const scoreish =
      /(\b\d{1,3}(?:\.\d+)?\s*%|\b\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\b|\b[1-8]\s*\/\s*[1-8]\b)/i;
    const selectors =
      itemKind === "deadline"
        ? [
            "tr",
            "li",
            "article",
            ".card",
            ".list-group-item",
            "[class*='task' i]",
            "[class*='deadline' i]",
            "[class*='assignment' i]",
            "[class*='assessment' i]",
            "[class*='event' i]",
          ]
        : itemKind === "grade"
        ? [
            "tr",
            "li",
            "article",
            ".card",
            ".list-group-item",
            "[class*='grade' i]",
            "[class*='score' i]",
            "[class*='assessment' i]",
            "[class*='assignment' i]",
            "[class*='result' i]",
          ]
        : [
            "li",
            "article",
            ".card",
            ".list-group-item",
            "[class*='announcement' i]",
            "[class*='notice' i]",
            "[class*='bulletin' i]",
            "[class*='post' i]",
            "[class*='message' i]",
          ];

    const elements = new Set<Element>();
    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((element) => elements.add(element));
    }

    const records: RawExtractedItem[] = [];
    const seen = new Set<string>();

    for (const element of elements) {
      if (!isVisible(element)) {
        continue;
      }

      const text = clean((element as HTMLElement).innerText || element.textContent || "");
      if (text.length < 8 || text.length > 1_200) {
        continue;
      }

      const useful =
        itemKind === "deadline"
          ? deadlineKeywords.test(text) || dateish.test(text)
          : itemKind === "grade"
          ? gradeKeywords.test(text) || scoreish.test(text)
          : announcementKeywords.test(text);
      if (!useful) {
        continue;
      }

      const key = text.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      records.push({
        title: bestTitle(element, text),
        text,
        href: (element.querySelector("a[href]") as HTMLAnchorElement | null)?.href,
        nearbyHeading: nearbyHeading(element),
      });
    }

    return records.slice(0, 200);

    function isVisible(element: Element): boolean {
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }

      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    function clean(value: string): string {
      return value
        .replace(/\u00a0/g, " ")
        .replace(/[ \t]+/g, " ")
        .replace(/\n\s+/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }

    function bestTitle(element: Element, fallbackText: string): string {
      const titleSelector = "h1,h2,h3,h4,h5,a,[class*='title' i],[class*='name' i]";
      const titleElement = element.querySelector(titleSelector);
      const titleText = clean(titleElement?.textContent ?? "");
      if (titleText && titleText.length <= 160) {
        return titleText;
      }

      return (
        fallbackText
          .split(/\n/)
          .map((line) => line.trim())
          .find((line) => line.length >= 3 && line.length <= 160) ?? fallbackText.slice(0, 160)
      );
    }

    function nearbyHeading(element: Element): string | undefined {
      let current: Element | null = element;
      for (let depth = 0; depth < 4 && current; depth += 1) {
        let sibling = current.previousElementSibling;
        while (sibling) {
          const heading = sibling.matches("h1,h2,h3,h4,h5,h6")
            ? sibling
            : sibling.querySelector("h1,h2,h3,h4,h5,h6");
          const text = clean(heading?.textContent ?? "");
          if (text && text.length <= 160) {
            return text;
          }
          sibling = sibling.previousElementSibling;
        }
        current = current.parentElement;
      }
      return undefined;
    }
  }, kind);
}

export function toDeadlineItems(
  rawItems: RawExtractedItem[],
  sourceUrl: string,
  referenceDate = new Date(),
): DeadlineItem[] {
  return rawItems
    .map((raw) => {
      const parsedDate = parseDate(raw.text, referenceDate);
      const title = chooseTitle(raw);
      const status = firstMatch(raw.text, /\b(overdue|submitted|completed|missing|late|draft|not submitted|upcoming)\b/i);

      return {
        title,
        course: raw.nearbyHeading,
        dueDateText: parsedDate?.text,
        dueAt: parsedDate?.date?.toISOString(),
        status,
        sourceUrl,
        href: raw.href,
        rawText: raw.text,
      };
    })
    .filter((item) => item.dueDateText || /\b(due|deadline|today|tomorrow|overdue|upcoming)\b/i.test(item.rawText));
}

export function toAnnouncementItems(
  rawItems: RawExtractedItem[],
  sourceUrl: string,
  referenceDate = new Date(),
): AnnouncementItem[] {
  return rawItems.map((raw) => {
    const parsedDate = parseDate(raw.text, referenceDate);
    const author = firstMatch(raw.text, /(?:posted by|by)\s+([A-Z][\w.'-]+(?:\s+[A-Z][\w.'-]+)*)/i);

    return {
      title: chooseTitle(raw),
      excerpt: raw.text.slice(0, 600),
      dateText: parsedDate?.text,
      author,
      course: raw.nearbyHeading,
      sourceUrl,
      href: raw.href,
      rawText: raw.text,
    };
  });
}

export function extractAllTasksDeadlinesFromText(
  text: string,
  sourceUrl: string,
  course: string | undefined,
  referenceDate = new Date(),
): DeadlineItem[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\u00a0/g, " ").trim())
    .filter(Boolean);
  const items: DeadlineItem[] = [];

  for (let index = 0; index < lines.length - 2; index += 1) {
    const month = normalizeMonth(lines[index]);
    const day = Number.parseInt(lines[index + 1], 10);
    if (!month || !Number.isInteger(day) || day < 1 || day > 31) {
      continue;
    }

    const title = lines[index + 2];
    if (!isLikelyTaskTitle(title)) {
      continue;
    }

    const blockEnd = nextMonthDayIndex(lines, index + 2);
    const block = lines.slice(index, blockEnd);
    const timeText = block.find((line) => /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b.+\b\d{1,2}:\d{2}\s*(?:AM|PM)\b/i.test(line));
    const status = block.find((line) => /^(Submitted|Pending|Late|Missing|Overdue|Not Submitted|Not Assessed Yet|Completed)$/i.test(line));
    const dueDateText = [month, String(day), timeText].filter(Boolean).join(" ");
    const dueAt = dateFromMonthDay(month, day, timeText, referenceDate)?.toISOString();

    items.push({
      title,
      course,
      dueDateText,
      dueAt,
      status,
      sourceUrl,
      rawText: block.join("\n"),
    });

    index = blockEnd - 1;
  }

  return items;
}

export function extractTasksAndDeadlinesFromText(
  text: string,
  sourceUrl: string,
  category: DeadlineCategory,
  links: LinkSummary[] = [],
  referenceDate = new Date(),
): DeadlineItem[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => cleanTextLine(line))
    .filter(Boolean);
  const dueIndexes = lines
    .map((line, index) => (parseManageBacDueDate(line, category, referenceDate) ? index : -1))
    .filter((index) => index >= 0);
  const items: DeadlineItem[] = [];

  for (let index = 0; index < dueIndexes.length; index += 1) {
    const dueIndex = dueIndexes[index];
    const titleIndex = dueIndex - 1;
    const title = lines[titleIndex];
    const due = parseManageBacDueDate(lines[dueIndex], category, referenceDate);
    if (!title || !due || !isLikelyTaskPageTitle(title)) {
      continue;
    }

    const nextDueIndex = dueIndexes[index + 1];
    const blockEnd =
      nextDueIndex === undefined
        ? footerIndex(lines, dueIndex + 1) ?? lines.length
        : Math.max(dueIndex + 1, itemStartIndexForDue(lines, nextDueIndex));
    const block = lines.slice(titleIndex, blockEnd);
    const course = courseLine(lines[dueIndex + 1]);
    const status = block.find((line) => isTaskStatus(line));

    items.push({
      title,
      course,
      category,
      dueDateText: due.text,
      dueAt: due.date.toISOString(),
      status,
      sourceUrl,
      href: hrefForTitle(title, links),
      rawText: block.join("\n"),
    });
  }

  return items;
}

export function toGradeItems(rawItems: RawExtractedItem[], sourceUrl: string): GradeItem[] {
  return rawItems
    .map((raw) => {
      const scoreText = firstMatch(
        raw.text,
        /(\b\d{1,3}(?:\.\d+)?\s*%|\b\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\b)/,
      );
      const gradeText = firstMatch(
        raw.text,
        /(\b(?:IB\s*)?(?:grade|level|mark)\s*[:=\-]?\s*[1-8]\b|\b[1-8]\s*\/\s*[1-8]\b)/i,
      );
      const weightText = firstMatch(raw.text, /(\bweight(?:ing)?\s*[:=\-]?\s*\d{1,3}(?:\.\d+)?\s*%)/i);
      const title = chooseTitle(raw);
      const parsedDate = parseDate(gradeDateSource(raw.text, title, scoreText, gradeText), new Date(), false);

      return {
        title,
        course: raw.nearbyHeading,
        scoreText,
        gradeText,
        weightText,
        dateText: parsedDate?.text,
        recordedAt: parsedDate?.date?.toISOString(),
        sourceUrl,
        href: raw.href,
        rawText: raw.text,
      };
    })
    .filter((item) => item.scoreText || item.gradeText);
}

export function computeGpaSummary(pageTexts: string[], grades: GradeItem[]): GpaSummary {
  void grades;
  const joinedText = pageTexts.join("\n");
  const explicitGpa = extractExplicitGpa(joinedText);

  const notes = [
    explicitGpa !== undefined
      ? "Found an explicit GPA value on the scraped page."
      : "No explicit GPA value found on the scraped pages.",
    "GPA estimation is disabled. Percentages and IB 1-7 grades are never converted into GPA.",
  ];

  return {
    explicitGpa,
    scale: "ManageBac page value",
    notes,
    components: [],
  };
}

export function dedupeDeadlines(items: DeadlineItem[]): DeadlineItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = [item.title, item.course ?? "", item.dueDateText ?? "", item.rawText.slice(0, 120)]
      .join("|")
      .toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function dedupeAnnouncements(items: AnnouncementItem[]): AnnouncementItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = [item.title, item.dateText ?? "", item.rawText.slice(0, 120)].join("|").toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function dedupeResources(items: ResourceItem[]): ResourceItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.href.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function dedupeGrades(items: GradeItem[]): GradeItem[] {
  const seen = new Set<string>();
  const merged: GradeItem[] = [];

  for (const item of items.filter((candidate) => candidate.scoreText || candidate.gradeText)) {
    const duplicateIndex = merged.findIndex((candidate) => exactGradeKey(candidate) === exactGradeKey(item));
    if (duplicateIndex >= 0) {
      if (gradeItemQuality(item) > gradeItemQuality(merged[duplicateIndex])) {
        merged[duplicateIndex] = item;
      }
      continue;
    }

    const looseIndex = merged.findIndex((candidate) => looselySameGrade(candidate, item));
    if (looseIndex >= 0) {
      const existing = merged[looseIndex];
      if (isBareGradeItem(existing) || gradeItemQuality(item) > gradeItemQuality(existing)) {
        merged[looseIndex] = item;
      }
      continue;
    }

    merged.push(item);
  }

  return merged.filter((item) => {
    const key = [item.title, item.course ?? "", item.scoreText ?? "", item.gradeText ?? "", item.rawText.slice(0, 120)]
      .join("|")
      .toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function exactGradeKey(item: GradeItem): string {
  return [
    normalizeComparable(item.title),
    normalizeComparable(item.course ?? ""),
    item.scoreText ?? "",
    item.gradeText ?? "",
    item.dateText ?? "",
    item.recordedAt ?? "",
  ]
    .join("|")
    .toLowerCase();
}

function looselySameGrade(a: GradeItem, b: GradeItem): boolean {
  if (!isBareGradeItem(a) && !isBareGradeItem(b)) {
    return false;
  }

  const sameGradeValue =
    normalizeComparable(a.course ?? "") === normalizeComparable(b.course ?? "") &&
    normalizeComparable(a.scoreText ?? "") === normalizeComparable(b.scoreText ?? "") &&
    normalizeComparable(a.gradeText ?? "") === normalizeComparable(b.gradeText ?? "");
  if (!sameGradeValue) {
    return false;
  }

  const aDate = gradeDateKey(a);
  const bDate = gradeDateKey(b);
  return !aDate || !bDate || aDate === bDate || isBareGradeItem(a) || isBareGradeItem(b);
}

function gradeDateKey(item: GradeItem): string {
  return item.recordedAt?.slice(0, 10) ?? normalizeComparable(item.dateText ?? "");
}

function isBareGradeItem(item: GradeItem): boolean {
  const title = normalizeComparable(item.title);
  const score = normalizeComparable(item.scoreText ?? "");
  const grade = normalizeComparable(item.gradeText ?? "");
  return (
    title === score ||
    title === grade ||
    /^\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?(?:\s*pts?)?$/.test(title) ||
    /^\d{1,3}(?:\.\d+)?\s*%$/.test(title)
  );
}

function gradeItemQuality(item: GradeItem): number {
  return [
    !isBareGradeItem(item) ? 5 : 0,
    item.course ? 2 : 0,
    item.dateText || item.recordedAt ? 2 : 0,
    item.href ? 1 : 0,
    item.rawText.length > item.title.length ? 1 : 0,
  ].reduce((sum, value) => sum + value, 0);
}

function chooseTitle(raw: RawExtractedItem): string {
  const lines = raw.text
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const candidate =
    [raw.title, ...lines].find(
      (line) =>
        line.length >= 3 &&
        line.length <= 140 &&
        !/^(due|deadline|score|grade|mark|points?|submitted|overdue|upcoming)\b/i.test(line),
    ) ?? raw.title;

  return candidate.replace(/\s+/g, " ").trim();
}

function parseDate(text: string, referenceDate: Date, forwardDate = true): { text: string; date: Date } | undefined {
  const results = chrono.parse(text, referenceDate, { forwardDate });
  const first = results.find((result) => result.start);
  if (!first) {
    return undefined;
  }

  return {
    text: first.text,
    date: first.start.date(),
  };
}

function firstMatch(text: string, pattern: RegExp): string | undefined {
  return text.match(pattern)?.[1]?.trim();
}

function gradeDateSource(text: string, title: string, scoreText: string | undefined, gradeText: string | undefined): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => normalizeComparable(line) !== normalizeComparable(title))
    .filter((line) => !scoreText || !normalizeComparable(line).includes(normalizeComparable(scoreText)))
    .filter((line) => !gradeText || normalizeComparable(line) !== normalizeComparable(gradeText));

  return lines.join("\n") || text;
}

function extractExplicitGpa(text: string): number | undefined {
  const match = text.match(/(?:\bGPA\b|Grade Point Average)\s*(?:[:=]|is)?\s*([0-4](?:\.\d{1,3})?)/i);
  return match ? Number.parseFloat(match[1]) : undefined;
}

function nextMonthDayIndex(lines: string[], start: number): number {
  for (let index = start; index < lines.length - 1; index += 1) {
    if (normalizeMonth(lines[index]) && /^\d{1,2}$/.test(lines[index + 1])) {
      return index;
    }
  }
  return Math.min(lines.length, start + 12);
}

function normalizeMonth(value: string): string | undefined {
  const match = value.match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)$/i);
  if (!match) {
    return undefined;
  }

  const normalized = match[1].slice(0, 3).toUpperCase();
  return normalized === "SEP" ? "SEP" : normalized;
}

function isLikelyTaskTitle(value: string | undefined): value is string {
  if (!value || value.length < 3 || value.length > 180) {
    return false;
  }

  return !/^(Formative|Summative|Assessment|Submitted|Pending|Late|Missing|Overdue|Not Submitted|Not Assessed Yet|[ABCDF]\b|N\/A|\d+(?:\.\d+)?\s*\/\s*\d+)/i.test(value);
}

function dateFromMonthDay(month: string, day: number, timeText: string | undefined, referenceDate: Date): Date | undefined {
  const monthIndex = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"].indexOf(month);
  if (monthIndex < 0) {
    return undefined;
  }

  const date = new Date(referenceDate);
  date.setFullYear(referenceDate.getFullYear(), monthIndex, day);
  date.setHours(23, 59, 0, 0);

  const timeMatch = timeText?.match(/\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/i);
  if (timeMatch) {
    let hours = Number.parseInt(timeMatch[1], 10);
    const minutes = Number.parseInt(timeMatch[2], 10);
    const meridiem = timeMatch[3].toUpperCase();
    if (meridiem === "PM" && hours < 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;
    date.setHours(hours, minutes, 0, 0);
  }

  if (date.getTime() - referenceDate.getTime() > 45 * 24 * 60 * 60 * 1000 && monthIndex >= 7) {
    date.setFullYear(date.getFullYear() - 1);
  }

  return date;
}

function parseManageBacDueDate(
  value: string,
  category: DeadlineCategory,
  referenceDate: Date,
): { text: string; date: Date } | undefined {
  const match = value
    .trim()
    .match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+(\d{1,2}),\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) {
    return undefined;
  }

  const month = normalizeMonth(match[1]);
  const monthIndex = month
    ? ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"].indexOf(month)
    : -1;
  if (monthIndex < 0) {
    return undefined;
  }

  const day = Number.parseInt(match[2], 10);
  let hours = Number.parseInt(match[3], 10);
  const minutes = Number.parseInt(match[4], 10);
  const meridiem = match[5].toUpperCase();
  if (meridiem === "PM" && hours < 12) hours += 12;
  if (meridiem === "AM" && hours === 12) hours = 0;

  let year = referenceDate.getFullYear();
  let date = new Date(referenceDate);
  date.setFullYear(year, monthIndex, day);
  date.setHours(hours, minutes, 0, 0);

  const startOfToday = new Date(referenceDate);
  startOfToday.setHours(0, 0, 0, 0);

  if (category === "upcoming" && date.getTime() < startOfToday.getTime() && monthIndex < referenceDate.getMonth()) {
    year += 1;
  }

  if (category !== "upcoming" && date.getTime() - referenceDate.getTime() > 45 * 24 * 60 * 60 * 1000) {
    year -= 1;
  }

  date = new Date(referenceDate);
  date.setFullYear(year, monthIndex, day);
  date.setHours(hours, minutes, 0, 0);

  return {
    text: value.trim(),
    date,
  };
}

function courseLine(value: string | undefined): string | undefined {
  if (!value || /^(Formative|Summative|Assessment|Submitted|Pending|Late|Missing|Overdue|Not Submitted|Not Assessed Yet)$/i.test(value)) {
    return undefined;
  }

  return value;
}

function isTaskStatus(value: string): boolean {
  return /^(Pending|Submitted|Late|Missing|Overdue|Not Submitted|Not Assessed Yet|Complete|Completed|Returned|Excused)$/i.test(
    value,
  );
}

function isLikelyTaskPageTitle(value: string): boolean {
  return (
    isLikelyTaskTitle(value) &&
    !/^(Upcoming|Past|Overdue|All Classes and Year Groups|Show More|Guides|Submit Coursework|Privacy Preferences)$/i.test(
      value,
    ) &&
    !/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+\d{1,2}$/i.test(
      value,
    )
  );
}

function itemStartIndexForDue(lines: string[], dueIndex: number): number {
  return dueIndex >= 2 && isTaskDateHeading(lines[dueIndex - 2]) ? dueIndex - 2 : dueIndex - 1;
}

function footerIndex(lines: string[], start: number): number | undefined {
  const index = lines
    .slice(start)
    .findIndex((line) => /^(Show More|Guides|Chat Bot|Privacy Preferences|Customize|Accept Only Necessary|Accept All)$/i.test(line));
  return index >= 0 ? start + index : undefined;
}

function isTaskDateHeading(value: string): boolean {
  return /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+\d{1,2}$/i.test(
    value,
  );
}

function hrefForTitle(title: string, links: LinkSummary[]): string | undefined {
  const normalizedTitle = normalizeComparable(title);
  return (
    links.find((link) => normalizeComparable(link.text) === normalizedTitle && /\/core_tasks\//.test(link.href))
      ?.href ??
    links.find((link) => normalizeComparable(link.text).includes(normalizedTitle) && /\/core_tasks\//.test(link.href))
      ?.href
  );
}

function normalizeComparable(value: string): string {
  return cleanTextLine(value).toLowerCase();
}

function cleanTextLine(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
}

// \u2500\u2500\u2500 Assignment Details \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

export async function extractAssignmentDetails(page: Page, sourceUrl: string): Promise<AssignmentDetails> {
  const [title, instructions, course, dueAt, attachments, rubric, submissionUrl] = await Promise.all([
    firstVisibleText(page, [
      ".task-title",
      ".assignment-title h1",
      "h1.title",
      "h1",
      ".page-title h1",
      ".page-title",
    ]),
    firstVisibleText(page, [
      ".task-description",
      ".assignment-description",
      ".description",
      ".instructions",
      ".task-body",
      ".content-body",
      ".ql-editor",
      ".redactor-content",
      "[data-test='task-description']",
      ".panel-body p",
    ]),
    firstVisibleText(page, [
      ".class-name",
      ".course-name",
      ".breadcrumb li:nth-child(2) a",
      "nav ol.breadcrumb li:nth-child(2)",
      ".breadcrumb-item:nth-child(2) a",
    ]),
    firstVisibleText(page, [
      ".due-date",
      ".deadline",
      ".task-due",
      "[data-test='due-date']",
      ".date-badge",
      ".due",
      "[class*='due-date' i]",
      "[class*='deadline' i]",
    ]),
    extractAttachments(page),
    extractRubricTable(page),
    extractSubmissionUrl(page),
  ]);

  return {
    title: (title ?? "Unknown").split("\n")[0].trim(),
    course: course?.trim() || undefined,
    dueAt: dueAt?.trim() || undefined,
    instructions: (instructions ?? "").slice(0, 4_000),
    rubric,
    attachments: attachments.slice(0, 30),
    submissionUrl: submissionUrl || undefined,
    sourceUrl,
  };
}

async function firstVisibleText(page: Page, selectors: string[]): Promise<string | undefined> {
  for (const selector of selectors) {
    try {
      const el = page.locator(selector).first();
      if ((await el.count()) > 0 && (await el.isVisible().catch(() => false))) {
        const text = await el.innerText({ timeout: 3_000 });
        const trimmed = text.replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").trim();
        if (trimmed.length >= 2) {
          return trimmed;
        }
      }
    } catch {
      // try next selector
    }
  }
  return undefined;
}

async function extractAttachments(page: Page): Promise<AttachmentSummary[]> {
  return page
    .$$eval(
      [
        ".attachments a[href]",
        ".task-attachments a[href]",
        ".attached-files a[href]",
        ".file-attachments a[href]",
        "a[href*='/download/']",
        "a[href*='/attachment/']",
        "a[href*='amazonaws.com']",
        "a[href*='blob.core.windows.net']",
      ].join(", "),
      (anchors) =>
        anchors
          .map((a) => ({
            name: (a.textContent ?? "").replace(/\s+/g, " ").trim(),
            url: (a as HTMLAnchorElement).href,
          }))
          .filter((item) => item.name.length > 0 && item.url.length > 0),
    )
    .catch(() => [] as AttachmentSummary[]);
}

const FILE_EXTENSION_PATTERN =
  /\.(pdf|docx?|pptx?|xlsx?|csv|zip|rar|txt|rtf|jpe?g|png|gif|mp4|mov|mp3|wav|key|pages|numbers)(\?|#|$)/i;

export async function extractResourceLinks(page: Page, sourceUrl: string, course?: string): Promise<ResourceItem[]> {
  const links = await page
    .$$eval(
      [
        ".resources a[href]",
        ".resource-list a[href]",
        ".classwork a[href]",
        ".materials a[href]",
        ".files a[href]",
        ".attachments a[href]",
        "a[href*='/download/']",
        "a[href*='/attachment/']",
        "a[href*='amazonaws.com']",
        "a[href*='blob.core.windows.net']",
        "a[href]",
      ].join(", "),
      (anchors) =>
        anchors.map((a) => ({
          text: (a.textContent ?? "").replace(/\s+/g, " ").trim(),
          href: (a as HTMLAnchorElement).href,
        })),
    )
    .catch(() => [] as Array<{ text: string; href: string }>);

  const seen = new Set<string>();
  const items: ResourceItem[] = [];
  for (const link of links) {
    if (!link.href || seen.has(link.href)) {
      continue;
    }

    const looksLikeFile =
      FILE_EXTENSION_PATTERN.test(link.href) ||
      /\/(download|attachment|resource|material)s?\//i.test(link.href) ||
      /amazonaws\.com|blob\.core\.windows\.net/i.test(link.href);
    if (!looksLikeFile) {
      continue;
    }

    seen.add(link.href);
    items.push({
      title: link.text || link.href.split("/").pop() || link.href,
      href: link.href,
      course,
      sourceUrl,
    });
  }

  return items;
}

async function extractRubricTable(page: Page): Promise<RubricCriterion[]> {
  const raw = await page
    .$$eval(
      [
        ".rubric-criterion",
        ".rubric-row",
        ".criterion-row",
        ".assessment-rubric tr",
        "table.rubric tr",
        ".rubric tbody tr",
        "[class*='rubric' i] tr",
        "[class*='criterion' i]",
      ].join(", "),
      (rows) =>
        rows
          .map((row) => {
            const cells = Array.from(row.querySelectorAll("td, th"));
            if (cells.length === 0) {
              return null;
            }
            const criterion = (cells[0]?.textContent ?? "").replace(/\s+/g, " ").trim();
            const descriptors = cells
              .slice(1)
              .map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim())
              .filter((d) => d.length > 0);
            const scoreMatch = criterion.match(/\((\d+)\s*(?:pts?|marks?|points?)?\)/i);
            return criterion.length > 0
              ? { criterion, descriptors, maxScore: scoreMatch ? Number.parseInt(scoreMatch[1]) : undefined }
              : null;
          })
          .filter((item) => item !== null && item.criterion.length > 0),
    )
    .catch(() => []);
  return raw as RubricCriterion[];
}

async function extractSubmissionUrl(page: Page): Promise<string> {
  return page
    .$$eval(
      [
        "a[href*='/submit']",
        "a[href*='/submissions/new']",
        "a[href*='submit_task']",
        "button[data-modal-target*='submit']",
      ].join(", "),
      (els) => (els[0] as HTMLAnchorElement)?.href ?? "",
    )
    .catch(() => "");
}

// \u2500\u2500\u2500 Assignment Submission \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

export async function performSubmission(
  page: Page,
  assignmentUrl: string,
  options: { filePath?: string; textResponse?: string; dryRun: boolean },
): Promise<{ screenshotBase64?: string; message: string; validated: boolean; fileName?: string }> {
  const submitTriggerSelector = [
    "a[href*='/submit']",
    "a[href*='/submissions/new']",
    "button:has-text('Submit')",
    "a:has-text('Submit')",
    "button[data-modal-target*='submit']",
    "input[type='submit'][value*='Submit' i]",
  ].join(", ");

  const triggerCount = await page.locator(submitTriggerSelector).count();
  if (triggerCount === 0) {
    throw new Error("No submission button or link found on this assignment page. Check the URL or that this task accepts submissions.");
  }

  await page.locator(submitTriggerSelector).first().click({ timeout: 10_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(500);

  let fileName: string | undefined;

  if (options.filePath) {
    const fileInput = page.locator("input[type='file']").first();
    if ((await fileInput.count()) === 0) {
      throw new Error("No file upload input found in the submission modal. This task may only accept text responses.");
    }
    await fileInput.setInputFiles(options.filePath, { timeout: 10_000 });
    await page.waitForTimeout(300);
    fileName = options.filePath.split(/[\\/]/).pop();
  }

  if (options.textResponse) {
    const textArea = page.locator("textarea, .ql-editor, [contenteditable='true']").first();
    if ((await textArea.count()) > 0) {
      await textArea.fill(options.textResponse, { timeout: 5_000 });
    }
  }

  const screenshotBuf = await page.screenshot({ fullPage: false, timeout: 10_000 });
  const screenshotBase64 = screenshotBuf.toString("base64");

  if (options.dryRun) {
    return {
      screenshotBase64,
      message: "Dry run complete. Screenshot captured. File attached and form filled but not submitted. Set dryRun: false to confirm.",
      validated: true,
      fileName,
    };
  }

  const submitSelector = [
    "button[type='submit']:not([disabled])",
    "input[type='submit']:not([disabled])",
    "button:has-text('Submit'):not([disabled])",
  ].join(", ");

  const submitBtn = page.locator(submitSelector).last();
  if ((await submitBtn.count()) === 0) {
    throw new Error("Could not find a submit button inside the submission form.");
  }

  await submitBtn.click({ timeout: 10_000 });
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(500);

  const finalScreenshot = await page.screenshot({ fullPage: false, timeout: 10_000 });

  return {
    screenshotBase64: finalScreenshot.toString("base64"),
    message: "Submission completed. Screenshot of post-submission page captured.",
    validated: true,
    fileName,
  };
}

// \u2500\u2500\u2500 Program Info (CAS / EE) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

const CAS_SEEDS = [
  "/student/cas",
  "/student/activities",
  "/student/creativity_activity_service",
  "/cas",
  "/activities",
  "/student/home#cas",
];

const EE_SEEDS = [
  "/student/extended_essay",
  "/student/ee",
  "/extended_essay",
  "/student/research",
];

export async function extractProgramInfo(
  page: Page,
  snapshot: { text: string; url: string; links: { text: string; href: string }[] },
  kind: "cas" | "ee",
): Promise<ProgramInfo> {
  const text = snapshot.text;
  const sourceUrl = snapshot.url;

  const reflections = extractReflectionsFromText(text, kind);
  const supervisorMatch = text.match(/supervisor\s*[:\-\u2013]\s*([A-Z][a-zA-Z\-'.]+(?:\s+[A-Z][a-zA-Z\-'.]+)+)/i);
  const supervisorName = supervisorMatch?.[1]?.trim();

  const extra: Record<string, string> = {};

  if (kind === "ee") {
    const subjectMatch = text.match(/subject\s*[:\-\u2013]\s*([^\n]{3,60})/i);
    if (subjectMatch) extra["subject"] = subjectMatch[1].trim();
    const titleMatch = text.match(/(?:essay\s+)?title\s*[:\-\u2013]\s*([^\n]{5,120})/i);
    if (titleMatch) extra["title"] = titleMatch[1].trim();
    const wordMatch = text.match(/(\d{2,5})\s*words?/i);
    if (wordMatch) extra["wordCount"] = wordMatch[1];
  }

  const status = /completed|finished|approved|signed\s+off/i.test(text)
    ? "completed"
    : /submitted/i.test(text)
      ? "submitted"
      : /not\s+started|no\s+activities/i.test(text)
        ? "not_started"
        : "active";

  return { status, reflections, supervisorName, extra, notes: [], sourceUrl };
}

function extractReflectionsFromText(text: string, kind: "cas" | "ee"): ProgramReflection[] {
  const reflections: ProgramReflection[] = [];
  const datePattern = /\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\w+ \d{1,2},?\s*\d{4})\b/;
  const lines = text.split(/\n/);
  const keyword = kind === "cas" ? /reflection|activity|experience/i : /reflection|draft|meeting/i;

  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i].trim();
    if (line.length < 8 || line.length > 160 || !keyword.test(line)) {
      continue;
    }
    const dateMatch = line.match(datePattern);
    const excerpt = lines
      .slice(i + 1, i + 4)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .join(" ")
      .slice(0, 200);
    reflections.push({ title: line, date: dateMatch?.[0], excerpt });
    if (reflections.length >= 10) {
      break;
    }
  }
  return reflections;
}

export { CAS_SEEDS, EE_SEEDS };

// ─── MYP Criterion Score Extractor ───────────────────────────────────────────
// Task pages render scores as separate lines: "C:\n6\n8" means criterion C = 6/8.

export function extractCriterionScoresFromText(
  text: string,
  sourceUrl: string,
  taskTitle: string,
  recordedAt?: string,
): GradeItem[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\u00a0/g, " ").trim())
    .filter(Boolean);
  const items: GradeItem[] = [];

  for (let i = 0; i < lines.length - 2; i++) {
    const criterionMatch = lines[i].match(/^([A-D]):$/);
    if (!criterionMatch) {
      continue;
    }

    const score = Number.parseInt(lines[i + 1], 10);
    const max = Number.parseInt(lines[i + 2], 10);

    if (!Number.isInteger(score) || !Number.isInteger(max) || max <= 0 || score < 0 || score > max) {
      continue;
    }

    items.push({
      title: `${taskTitle} — Criterion ${criterionMatch[1]}`,
      scoreText: `${score}/${max}`,
      dateText: recordedAt,
      recordedAt,
      sourceUrl,
      href: sourceUrl,
      rawText: lines.slice(i, i + 3).join("\n"),
    });

    i += 2;
  }

  return items;
}
