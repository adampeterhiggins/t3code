/**
 * Every table of the server's database, by what a history archive does with it.
 * `tables.fork.test.ts` fails when a migration adds a table that is missing here.
 */

/** Rows that belong to one thread. `heavy` ones are copied a thread at a time. */
export interface ThreadTable {
  readonly name: string;
  /** The column naming the thread the row belongs to. */
  readonly thread: string;
  readonly heavy: boolean;
}

const threadTable = (name: string, options?: Partial<Omit<ThreadTable, "name">>): ThreadTable => ({
  name,
  thread: "thread_id",
  heavy: true,
  ...options,
});

export const THREADS_TABLE = "orchestration_v2_projection_threads";
export const PROJECTS_TABLE = "projection_projects";
export const SCHEDULED_TASKS_TABLE = "scheduled_tasks";

/** Copied with their thread. Parents come before the rows that point at them. */
export const THREAD_TABLES: ReadonlyArray<ThreadTable> = [
  threadTable("orchestration_v2_projection_runs"),
  threadTable("orchestration_v2_projection_run_attempts"),
  threadTable("orchestration_v2_projection_nodes"),
  threadTable("orchestration_v2_projection_subagents"),
  threadTable("orchestration_v2_projection_provider_threads"),
  threadTable("orchestration_v2_projection_provider_turns"),
  threadTable("orchestration_v2_projection_messages"),
  threadTable("orchestration_v2_projection_turn_items"),
  threadTable("orchestration_v2_turn_item_positions"),
  threadTable("orchestration_v2_projection_runtime_requests"),
  threadTable("orchestration_v2_projection_plans"),
  threadTable("orchestration_v2_projection_context_handoffs"),
  threadTable("orchestration_v2_projection_context_transfers", { thread: "target_thread_id" }),
  threadTable("orchestration_v2_projection_checkpoint_scopes"),
  threadTable("orchestration_v2_projection_checkpoints"),
  // A V1 thread opened for the first time reads its transcript from these two.
  threadTable("orchestration_v2_legacy_imports"),
  threadTable("projection_thread_messages"),
  // These change without an orchestration event, so an export reads them last.
  threadTable("mcp_app_model_context", { heavy: false }),
  threadTable("fork_message_drafts", { heavy: false }),
  threadTable("fork_thread_tabs", { heavy: false }),
];

/** Copied with the tab group their thread sits in, keyed by `group_id`. */
export const GROUP_TABLES = [
  "fork_thread_tab_groups",
  "fork_linear_thread_links",
  "fork_github_issue_thread_links",
  "fork_slack_thread_links",
  "fork_discord_thread_links",
  "fork_notion_thread_links",
  "fork_google_thread_links",
  "fork_granola_thread_links",
] as const;

/** Written by the importing server instead of copied. */
export const REBUILT_TABLES = [
  // One `thread.created` event stands for an imported thread; pruning drops the rest anyway.
  "orchestration_events",
  "orchestration_v2_projection_metadata",
  "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_projection_turn_item_ordinal_buckets",
  "orchestration_v2_projection_thread_item_counts",
  "orchestration_v2_message_cjk_search",
  "orchestration_v2_message_cjk_search_config",
  "orchestration_v2_message_cjk_search_data",
  "orchestration_v2_message_cjk_search_docsize",
  "orchestration_v2_message_cjk_search_idx",
  "orchestration_v2_message_search",
  "orchestration_v2_message_search_config",
  "orchestration_v2_message_search_data",
  "orchestration_v2_message_search_docsize",
  "orchestration_v2_message_search_idx",
  "effect_sql_migrations",
  "fork_schema_migrations",
  "fork_history_imports",
] as const;

/** Left behind: it only means something on the machine that wrote it, or it is a credential. */
export const MACHINE_LOCAL_TABLES = [
  "launch_notices",
  // Widgets belong to the environment, even when a button sends to a thread.
  "home_widgets",
  // Live provider sessions and work in flight.
  "orchestration_v2_projection_provider_sessions",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_effect_outbox",
  "orchestration_v2_thread_launch_workflows",
  "provider_auto_update_releases",
  "provider_session_runtime",
  "projection_thread_sessions",
  "pending_settle_scripts",
  // Receipts for commands this server has already answered.
  "orchestration_command_receipts",
  "orchestration_v2_command_receipts",
  // Sign-ins, links and approvals.
  "auth_connect_devices",
  "auth_pairing_links",
  "auth_sessions",
  "peer_environment_links",
  "layout_command_approvals",
  "issue_tracker_accounts",
  "issue_tracker_bindings",
  // Anything that would act by itself on two machines at once.
  "fork_thread_link_watches",
  "fork_linear_assignment_issues",
  "fork_linear_assignment_rules",
  "scheduled_task_webhook_deliveries",
  "scheduled_task_webhook_pending",
  "scheduled_task_webhook_relay_deliveries",
  "scheduled_task_webhook_replay_keys",
  "workflow_hooks",
  "workflow_mail",
  "workflow_marks",
  "workflow_opened_run_receipts",
  "workflow_pool_places",
  "workflow_run_references",
  "workflow_run_result_previews",
  "workflow_runs",
  "workflow_signals",
  "workflow_steps",
  "workflow_store",
  "workflow_triggers",
  "workflow_waits",
  // Folders, reviews and reports that are not part of a thread.
  "task_folders",
  "pull_request_files_viewed",
  "pull_request_review_guides",
  "agent_feedback",
  // V1 rows; every thread in them was imported into the V2 tables at startup.
  "orchestration_v2_events",
  "projection_threads",
  "projection_thread_pull_requests",
] as const;

/** Copied switched off and without webhook credentials; see `HistoryExporter`. */
export const SPECIAL_TABLES = [THREADS_TABLE, PROJECTS_TABLE, SCHEDULED_TASKS_TABLE] as const;

export const CLASSIFIED_TABLES: ReadonlySet<string> = new Set([
  ...THREAD_TABLES.map((table) => table.name),
  ...GROUP_TABLES,
  ...REBUILT_TABLES,
  ...MACHINE_LOCAL_TABLES,
  ...SPECIAL_TABLES,
]);
