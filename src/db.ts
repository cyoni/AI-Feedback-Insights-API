import Database from "better-sqlite3";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { AnalysisResult, Feedback, FeedbackStatus } from "./types.js";
import { assertTransition } from "./state-machine.js";

export function createDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('RECEIVED', 'ANALYZING', 'DONE', 'FAILED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      raw_ai_response TEXT,
      analysis_result TEXT,
      analysis_error TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      was_truncated INTEGER NOT NULL DEFAULT 0,
      original_token_count INTEGER,
      analysis_token_count INTEGER
    )
  `);
  addColumnIfMissing(db, "was_truncated", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "original_token_count", "INTEGER");
  addColumnIfMissing(db, "analysis_token_count", "INTEGER");
  return db;
}

export class FeedbackRepository {
  constructor(private readonly db: Database.Database) {}

  create(content: string): Feedback {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      INSERT INTO feedback (content, status, created_at, updated_at)
      VALUES (?, 'RECEIVED', ?, ?)
    `).run(content, now, now);
    return this.getById(Number(result.lastInsertRowid))!;
  }

  getById(id: number): Feedback | null {
    const row = this.db.prepare("SELECT * FROM feedback WHERE id = ?").get(id) as Row | undefined;
    return row ? toFeedback(row) : null;
  }

  list(): Feedback[] {
    const rows = this.db.prepare("SELECT * FROM feedback ORDER BY created_at DESC").all() as Row[];
    return rows.map(toFeedback);
  }

  recoverPendingAnalysis(): number[] {
    return this.db.transaction(() => {
      this.db.prepare(`
        UPDATE feedback
        SET status = 'RECEIVED', updated_at = ?
        WHERE status = 'ANALYZING'
      `).run(new Date().toISOString());

      const pending = this.db.prepare(`
        SELECT id FROM feedback WHERE status = 'RECEIVED' ORDER BY id
      `).all() as Array<{ id: number }>;
      return pending.map(({ id }) => id);
    }).immediate();
  }

  updateStatus(id: number, status: FeedbackStatus, error: string | null = null): void {
    const current = this.getById(id);
    if (!current) throw new Error(`Feedback ${id} not found`);
    assertTransition(current.status, status);
    const clearAnalysis = current.status === "FAILED" && status === "RECEIVED";
    this.db.prepare(`
      UPDATE feedback
      SET status = ?, analysis_error = ?,
          raw_ai_response = CASE WHEN ? THEN NULL ELSE raw_ai_response END,
          analysis_result = CASE WHEN ? THEN NULL ELSE analysis_result END,
          was_truncated = CASE WHEN ? THEN 0 ELSE was_truncated END,
          original_token_count = CASE WHEN ? THEN NULL ELSE original_token_count END,
          analysis_token_count = CASE WHEN ? THEN NULL ELSE analysis_token_count END,
          updated_at = ?
      WHERE id = ?
    `).run(status, error, clearAnalysis ? 1 : 0, clearAnalysis ? 1 : 0,
      clearAnalysis ? 1 : 0, clearAnalysis ? 1 : 0, clearAnalysis ? 1 : 0,
      new Date().toISOString(), id);
  }

  saveAnalysis(id: number, rawResponse: string, result: AnalysisResult, metadata: {
    wasTruncated: boolean;
    originalTokenCount: number;
    analysisTokenCount: number;
  }): void {
    const current = this.getById(id);
    if (!current) throw new Error(`Feedback ${id} not found`);
    assertTransition(current.status, "DONE");
    this.db.prepare(`
      UPDATE feedback
      SET status = 'DONE', raw_ai_response = ?, analysis_result = ?, analysis_error = NULL,
          was_truncated = ?, original_token_count = ?, analysis_token_count = ?,
          updated_at = ?, attempt_count = attempt_count + 1
      WHERE id = ?
    `).run(rawResponse, JSON.stringify(result), metadata.wasTruncated ? 1 : 0,
      metadata.originalTokenCount, metadata.analysisTokenCount, new Date().toISOString(), id);
  }

  saveFailure(id: number, error: string, rawResponse: string | null = null): void {
    const current = this.getById(id);
    if (!current) throw new Error(`Feedback ${id} not found`);
    assertTransition(current.status, "FAILED");
    this.db.prepare(`
      UPDATE feedback
      SET status = 'FAILED', raw_ai_response = COALESCE(?, raw_ai_response),
          analysis_error = ?, updated_at = ?, attempt_count = attempt_count + 1
      WHERE id = ?
    `).run(rawResponse, error, new Date().toISOString(), id);
  }
}

function addColumnIfMissing(db: Database.Database, name: string, definition: string): void {
  const columns = db.prepare("PRAGMA table_info(feedback)").all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE feedback ADD COLUMN ${name} ${definition}`);
  }
}

interface Row {
  id: number;
  content: string;
  status: FeedbackStatus;
  created_at: string;
  updated_at: string;
  raw_ai_response: string | null;
  analysis_result: string | null;
  analysis_error: string | null;
  attempt_count: number;
  was_truncated: number;
  original_token_count: number | null;
  analysis_token_count: number | null;
}

function toFeedback(row: Row): Feedback {
  return {
    ...row,
    analysis_result: row.analysis_result ? JSON.parse(row.analysis_result) : null,
    was_truncated: Boolean(row.was_truncated),
    original_token_count: row.original_token_count,
    analysis_token_count: row.analysis_token_count
  };
}
