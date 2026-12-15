import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Where imported threads and scheduled tasks came from. A thread stays `copying` until it is
 * complete, so a server that stopped halfway can tell its leftover rows from real ones.
 */
export const ensureHistoryImportSchema = Effect.fn("HistoryImport.ensureSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_history_imports (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      state TEXT NOT NULL,
      archive_id TEXT,
      source_environment_id TEXT,
      fork_run_ids_json TEXT,
      imported_at TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    )
  `;
  yield* sql`INSERT OR IGNORE INTO fork_schema_migrations (feature, version) VALUES ('history_imports', 1)`;
});
