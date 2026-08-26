export interface LinkSummary {
  text: string;
  href: string;
}

export interface ClassSummary {
  id?: string;
  name: string;
  path: string;
  href: string;
  sourceText: string;
}

export interface PageSnapshot {
  title: string;
  url: string;
  text: string;
  links: LinkSummary[];
}

export interface RawExtractedItem {
  title: string;
  text: string;
  href?: string;
  nearbyHeading?: string;
}

export interface DeadlineItem {
  title: string;
  course?: string;
  category?: "upcoming" | "past" | "overdue";
  dueDateText?: string;
  dueAt?: string;
  status?: string;
  sourceUrl: string;
  href?: string;
  rawText: string;
}

export interface GradeItem {
  title: string;
  course?: string;
  scoreText?: string;
  gradeText?: string;
  weightText?: string;
  dateText?: string;
  recordedAt?: string;
  sourceUrl: string;
  href?: string;
  rawText: string;
}

export interface GradeWeightItem {
  category: string;
  weightText: string;
  value?: number;
  sourceUrl: string;
  rawText: string;
}

export interface GpaSummary {
  explicitGpa?: number;
  scale: string;
  notes: string[];
  components: Array<{
    title: string;
    course?: string;
    value: number;
    source: "percent" | "ib-grade";
  }>;
}

export interface AttachmentSummary {
  name: string;
  url: string;
}

export interface RubricCriterion {
  criterion: string;
  descriptors: string[];
  maxScore?: number;
}

export interface AssignmentDetails {
  title: string;
  course?: string;
  dueAt?: string;
  instructions: string;
  rubric: RubricCriterion[];
  attachments: AttachmentSummary[];
  submissionUrl?: string;
  sourceUrl: string;
}

export interface SubmissionResult {
  dryRun: boolean;
  assignmentUrl: string;
  fileName?: string;
  validated: boolean;
  message: string;
  screenshotBase64?: string;
}

export interface ProgramReflection {
  title: string;
  date?: string;
  excerpt: string;
}

export interface ProgramInfo {
  status: "active" | "not_started" | "completed" | "submitted" | "not_available";
  reflections: ProgramReflection[];
  supervisorName?: string;
  extra: Record<string, string>;
  notes: string[];
  sourceUrl?: string;
}

export interface ResourceItem {
  title: string;
  href: string;
  course?: string;
  sourceUrl: string;
}

export interface AnnouncementItem {
  title: string;
  excerpt: string;
  dateText?: string;
  author?: string;
  course?: string;
  sourceUrl: string;
  href?: string;
  rawText: string;
}

export interface DownloadedFile {
  fileName: string;
  contentType: string;
  byteLength: number;
  base64: string;
  truncated: boolean;
  sourceUrl: string;
}
