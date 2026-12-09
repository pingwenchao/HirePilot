export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://localhost:8000";

export interface BatchListItem {
  id: string;
  job_title: string;
  status: string;
  total_files: number;
  completed_files: number;
  failed_files: number;
  total_tokens: number;
  estimated_cost: number;
  created_at: string;
}

export interface BatchCreateResponse {
  batch_id: string;
  job_title: string;
  status: string;
  total_files: number;
  cached_files: number;
  task_ids: string[];
}

export interface InflationFlag {
  type?: string;
  matched?: string;
  severity?: string;
  reason?: string;
}

export interface TaskFeedbackItem {
  id: string;
  role_category: string;
  original_score: number;
  adjusted_score: number;
  reason: string;
  created_at: string;
}

export interface EvidenceQuote {
  dimension?: string;
  quote: string;
  note?: string;
  verified_in_resume?: boolean;
}

export interface TaskSummary {
  id: string;
  batch_id: string;
  filename: string;
  file_sha256: string;
  status: string;
  retry_count: number;
  final_score: number | null;
  sub_scores: Record<string, number> | null;
  inflation_flags: InflationFlag[] | null;
  model_tier_used: string | null;
  token_usage: number;
  latency_ms: number;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface BatchDetail {
  id: string;
  job_title: string;
  jd_text: string;
  rubric_json: Record<string, unknown> | null;
  status: string;
  total_files: number;
  completed_files: number;
  failed_files: number;
  total_tokens: number;
  estimated_cost: number;
  cache_hit_count: number;
  cache_hit_rate: number;
  created_at: string;
  updated_at: string;
  tasks: TaskSummary[];
}

export interface TaskDetail extends TaskSummary {
  raw_text: string | null;
  parsed_sections: Record<string, unknown> | null;
  checkpoint_state: Record<string, unknown> | null;
  github_verification: Record<string, unknown> | null;
  evidence_quotes: EvidenceQuote[] | null;
  interview_questions: string[] | null;
}

export interface SSEProgressEvent {
  task_id?: string;
  batch_id: string;
  filename?: string;
  stage?: string;
  status: string;
  score?: number | null;
  completed: number;
  failed: number;
  total: number;
  batch_status?: string;
  cached?: boolean;
  error?: string;
}

export async function listBatches(): Promise<BatchListItem[]> {
  const res = await fetch(`${API_BASE}/api/v1/batches`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to list batches (${res.status})`);
  const data = await res.json();
  return data.items || [];
}

export async function createBatch(
  jobTitle: string,
  jdText: string,
  files: File[]
): Promise<BatchCreateResponse> {
  const form = new FormData();
  form.append("job_title", jobTitle);
  form.append("jd_text", jdText);
  for (const file of files) {
    form.append("files", file);
  }
  const res = await fetch(`${API_BASE}/api/v1/batches`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(err || `Upload failed (${res.status})`);
  }
  return res.json();
}

export async function getBatch(batchId: string): Promise<BatchDetail> {
  const res = await fetch(`${API_BASE}/api/v1/batches/${batchId}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch batch (${res.status})`);
  return res.json();
}

export async function retryFailedBatch(batchId: string): Promise<{ requeued_count: number }> {
  const res = await fetch(`${API_BASE}/api/v1/batches/${batchId}/retry-failed`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`Retry failed (${res.status})`);
  return res.json();
}

export async function getTaskDetail(taskId: string): Promise<TaskDetail> {
  const res = await fetch(`${API_BASE}/api/v1/tasks/${taskId}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch task (${res.status})`);
  return res.json();
}

export async function submitTaskFeedback(
  taskId: string,
  adjustedScore: number,
  reason: string
): Promise<{ id: string; adjusted_score: number; reason: string }> {
  const res = await fetch(`${API_BASE}/api/v1/tasks/${taskId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ adjusted_score: adjustedScore, reason }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(err || `Feedback submission failed (${res.status})`);
  }
  return res.json();
}

export async function getTaskFeedback(taskId: string): Promise<TaskFeedbackItem[]> {
  const res = await fetch(`${API_BASE}/api/v1/tasks/${taskId}/feedback`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch calibration feedback (${res.status})`);
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function seedDemoBenchmarks(): Promise<{ imported_count: number }> {
  const res = await fetch(`${API_BASE}/api/v1/benchmarks/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [
        {
          role_category: "agent",
          section_type: "project",
          tier_label: "S",
          content:
            "Built LangGraph multi-agent state machine with PostgreSQL pgvector HNSW + BM25 RRF hybrid search, Redis Streams XAUTOCLAIM zero task loss, and SSRF-hardened MCP tool verification.",
        },
        {
          role_category: "agent",
          section_type: "experience",
          tier_label: "A",
          content:
            "Optimized RAGFlow semantic chunking across 50+ tabular documents, improving Top-5 retrieval accuracy from 68% to 84% and reducing token spend by 25%.",
        },
        {
          role_category: "agent",
          section_type: "project",
          tier_label: "C",
          content:
            "Built a basic Library CRUD and Todo App website following a tutorial without concurrency testing or benchmarks.",
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Seed benchmarks failed (${res.status})`);
  return res.json();
}

export function batchEventsUrl(batchId: string): string {
  return `${API_BASE}/api/v1/batches/${batchId}/events`;
}
