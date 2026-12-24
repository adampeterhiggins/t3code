import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as GitHubCli from "../sourceControl/GitHubCli.ts";
import { DevinReviewAuth } from "./DevinReviewAuth.ts";
import * as DevinReviews from "./DevinReviews.ts";

const PR_URL = "https://github.com/acme/app/pull/7";

const output = (stdout: unknown) => ({
  exitCode: ChildProcessSpawner.ExitCode(0),
  stdout: JSON.stringify(stdout),
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

const thread = (id: string, commentId: number) => ({
  id: `PRRT_${commentId}`,
  isResolved: false,
  isOutdated: false,
  comments: {
    nodes: [
      {
        author: { login: "devin-ai-integration" },
        body: `<!-- devin-review-comment {"id": "${id}", "kind": "bug"} -->\n\n🔴 **Bug ${id}**\n\nBody.`,
        url: `${PR_URL}#discussion_r${commentId}`,
        path: "src/a.ts",
        line: 3,
      },
    ],
  },
});

const pullRequest = (number: number) => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  reviewThreads: { nodes: [thread("BUG_1", 101), thread("BUG_2", 102)] },
});

const jobs = {
  jobs: [
    {
      job_id: "job-1",
      status: "completed",
      commit_sha: "abc",
      job_type: "pr_review",
      created_at: "2026-11-02T10:00:00Z",
      versions: [{ id: "v1", created_at: "2026-11-02T10:01:00Z", metadata: { is_finished: true } }],
    },
  ],
};

const jobResult = {
  sections: [{ title: "Overview", text: "Adds uploads.", changes: [] }],
  file_contents_at_base: { "src/a.ts": "…" },
  lifeguard_result: {
    bugs: [
      {
        id: "BUG_1",
        title: "Retries never back off",
        severity: "severe",
        pr_comment_thread_id: "PRRT_101",
        pr_comment_id: "101",
        impact_summary: "Uploads stall.",
        suggested_edit: { type: "prompt", prompt: "Back off between retries." },
      },
    ],
    analyses: [],
    // Withheld from GitHub by the org's review settings.
    security_findings: [
      {
        id: "SEC_1",
        title: "Credentials in output",
        severity: "warning",
        category: "Secrets Exposure",
        description: "Prints the password.",
      },
    ],
  },
};

/** Devin's public status endpoint answers; the review app's API answers with `app`. */
const devinApi = (
  seen: Array<string>,
  app: (path: string) => readonly [number, unknown] = (path) =>
    path.endsWith("/jobs") ? [200, jobs] : [200, jobResult],
  reviewStatus = "completed",
) =>
  HttpClient.make((request) =>
    Effect.sync(() => {
      const path = new URL(request.url).pathname;
      seen.push(path);
      const [status, body] = path.startsWith("/v3/")
        ? [200, { status: reviewStatus, commit_sha: "abc", created_at: "2026-11-02T10:00:00Z" }]
        : app(path);
      return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status }));
    }),
  );

const reviews = (options: {
  readonly method?: "devin-login" | "service-key";
  readonly http: HttpClient.HttpClient;
  readonly execute?: GitHubCli.GitHubCli["Service"]["execute"];
}) =>
  DevinReviews.layer.pipe(
    Layer.provide([
      Layer.mock(GitHubCli.GitHubCli)({
        execute:
          options.execute ??
          (() => Effect.succeed(output({ data: { repository: { pullRequest: pullRequest(7) } } }))),
      }),
      Layer.mock(DevinReviewAuth)({
        credentials: Effect.succeedSome({
          method: options.method ?? "devin-login",
          apiKey: "token",
          orgId: "org-acme",
        }),
        markRevoked: Effect.void,
      }),
      Layer.succeed(HttpClient.HttpClient, options.http),
    ]),
  );

const get = DevinReviews.DevinReviews.use((service) => service.get({ url: PR_URL }));

describe("DevinReviews.get", () => {
  it.effect("reads findings from Devin, security ones included, with GitHub's thread state", () => {
    const seen: Array<string> = [];
    return Effect.gen(function* () {
      const review = yield* get;
      yield* get;
      assert.deepStrictEqual(review.walkthrough, [{ title: "Overview", text: "Adds uploads." }]);
      assert.deepStrictEqual(
        review.runs?.map((run) => [run.id, run.kind]),
        [["job-1", "full"]],
      );
      assert.strictEqual(review.findingsSource, "devin");
      assert.deepStrictEqual(
        review.findings.map((finding) => [
          finding.id,
          finding.kind,
          finding.source,
          finding.threadId,
          finding.url,
          finding.impactSummary,
        ]),
        [
          ["BUG_1", "bug", "github", "PRRT_101", `${PR_URL}#discussion_r101`, "Uploads stall."],
          ["SEC_1", "security", "devin", null, "https://app.devin.ai/review/acme/app/pull/7", null],
          // GitHub has a Devin thread Devin's data does not list.
          ["BUG_2", "bug", "github", "PRRT_102", `${PR_URL}#discussion_r102`, undefined],
        ],
      );
      assert.deepStrictEqual([review.openFindingCount, review.findingCount], [3, 3]);
      assert.include(review.markdown, "#### Medium · Security · Credentials in output");
      assert.notInclude(review.markdown, "may be missing");
      assert.include(review.markdown, "## Walkthrough");
      assert.include(review.markdown, "Back off between retries.");
      assert.deepStrictEqual(
        seen.filter((path) => path.startsWith("/pr-review/job-result/")),
        ["/pr-review/job-result/job-1/v1"],
      );
    }).pipe(Effect.provide(reviews({ http: devinApi(seen) })));
  });

  it.effect("re-reads a review in flight after 10 seconds, a finished one after a minute", () => {
    const statusReads = (status: string) => {
      const seen: Array<string> = [];
      return Effect.gen(function* () {
        yield* get;
        yield* TestClock.adjust("15 seconds");
        yield* get;
        return seen.filter((path) => path.startsWith("/v3/")).length;
      }).pipe(Effect.provide(reviews({ http: devinApi(seen, undefined, status) })));
    };
    return Effect.gen(function* () {
      assert.strictEqual(yield* statusReads("running"), 2);
      assert.strictEqual(yield* statusReads("completed"), 1);
    });
  });

  it.effect("returns GitHub's findings alone when Devin's review API fails", () =>
    Effect.gen(function* () {
      const review = yield* get;
      assert.isNull(review.walkthrough);
      assert.isNull(review.runs);
      assert.strictEqual(review.status, "completed");
      assert.strictEqual(review.findingsSource, "github");
      assert.deepStrictEqual(
        review.findings.map((finding) => [finding.id, finding.source, finding.threadId]),
        [
          ["BUG_1", "github", "PRRT_101"],
          ["BUG_2", "github", "PRRT_102"],
        ],
      );
      assert.include(review.markdown, "(Devin's review API could not be read)");
      assert.include(
        review.markdown,
        "Security findings Devin did not post to GitHub may be missing",
      );
    }).pipe(Effect.provide(reviews({ http: devinApi([], () => [500, { detail: "boom" }]) }))),
  );

  it.effect("does not call Devin's review API with a service key", () => {
    const seen: Array<string> = [];
    return Effect.gen(function* () {
      const review = yield* get;
      assert.isNull(review.walkthrough);
      assert.strictEqual(review.findingsSource, "github");
      assert.include(review.markdown, "need a Devin login, not a service key");
      assert.deepStrictEqual(seen, ["/v3/organizations/org-acme/pr-reviews"]);
    }).pipe(Effect.provide(reviews({ method: "service-key", http: devinApi(seen) })));
  });
});

describe("DevinReviews.trigger", () => {
  it.effect("reports Devin's reply to a started review as the status every reader sees", () => {
    const seen: Array<string> = [];
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        seen.push(`${request.method} ${new URL(request.url).pathname}`);
        const body =
          request.method === "POST"
            ? { status: "pending", commit_sha: "def", created_at: "2026-11-18T15:00:00Z" }
            : { status: "completed", commit_sha: "abc", created_at: "2026-11-02T10:00:00Z" };
        return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body)));
      }),
    );
    return Effect.gen(function* () {
      const service = yield* DevinReviews.DevinReviews;
      yield* service.status({ url: PR_URL });
      yield* service.trigger({ url: PR_URL });
      const status = yield* service.status({ url: PR_URL });
      assert.deepStrictEqual(status, {
        status: "pending",
        commitSha: "def",
        statusAt: "2026-11-18T15:00:00Z",
      });
      assert.strictEqual(seen.filter((entry) => entry.startsWith("GET /v3/")).length, 1);
    }).pipe(Effect.provide(reviews({ http, method: "service-key" })));
  });
});

describe("DevinReviews.summaries", () => {
  it.effect(
    "reads every pull request in one call, in input order, skipping unreadable ones",
    () => {
      const calls: Array<ReadonlyArray<string>> = [];
      const execute: GitHubCli.GitHubCli["Service"]["execute"] = (input) => {
        calls.push(input.args);
        return Effect.succeed(
          output({ data: { r0: { pullRequest: pullRequest(9) }, r1: { pullRequest: null } } }),
        );
      };
      return Effect.gen(function* () {
        const result = yield* DevinReviews.DevinReviews.use((service) =>
          service.summaries({
            urls: [
              "https://github.com/acme/app/pull/9",
              "not a url",
              "https://app.devin.ai/review/acme/app/pull/8",
              "https://github.com/acme/app/pull/9/files",
            ],
          }),
        );
        assert.deepStrictEqual(
          result.reviews.map((review) => [review.number, review.status, review.findingCount]),
          // GitHub's two threads, plus Devin's unposted security finding.
          [[9, "completed", 3]],
        );
        assert.strictEqual(calls.length, 1);
        assert.includeMembers([...calls[0]!], ["o0=acme", "n1=app", "p0=9", "p1=8"]);
      }).pipe(Effect.provide(reviews({ http: devinApi([]), execute })));
    },
  );

  it.effect("reads one at a time when one pull request fails the batch", () => {
    const notFound = () =>
      Effect.fail(
        new GitHubCli.GitHubPullRequestNotFoundError({ command: "gh", cwd: "", cause: null }),
      );
    const execute: GitHubCli.GitHubCli["Service"]["execute"] = (input) => {
      if (input.args.includes("p1=8")) return notFound();
      const number = Number(input.args.find((arg) => arg.startsWith("p0="))?.slice(3));
      return number === 8
        ? notFound()
        : Effect.succeed(output({ data: { r0: { pullRequest: pullRequest(number) } } }));
    };
    return Effect.gen(function* () {
      const result = yield* DevinReviews.DevinReviews.use((service) =>
        service.summaries({
          urls: [
            "https://github.com/acme/app/pull/9",
            "https://github.com/acme/app/pull/8",
            "https://github.com/acme/app/pull/7",
          ],
        }),
      );
      assert.deepStrictEqual(
        result.reviews.map((review) => review.number),
        [9, 7],
      );
    }).pipe(Effect.provide(reviews({ http: devinApi([]), execute })));
  });
});

describe("DevinReviews.list", () => {
  const execute: GitHubCli.GitHubCli["Service"]["execute"] = () =>
    Effect.succeed(
      output({
        data: {
          authored: {
            nodes: [{ ...pullRequest(7), updatedAt: "2026-11-02T10:00:00Z" }],
          },
          reviewing: { nodes: [] },
        },
      }),
    );
  const list = DevinReviews.DevinReviews.use((service) => service.list({}));

  it.effect("counts Devin's findings, security ones included", () =>
    Effect.gen(function* () {
      const result = yield* list;
      assert.deepStrictEqual(
        result.reviews.map((review) => [
          review.number,
          review.openFindingCount,
          review.findingCount,
        ]),
        [[7, 3, 3]],
      );
    }).pipe(Effect.provide(reviews({ http: devinApi([]), execute }))),
  );

  it.effect("counts GitHub's threads alone with a service key", () =>
    Effect.gen(function* () {
      const result = yield* list;
      assert.deepStrictEqual(
        result.reviews.map((review) => [review.openFindingCount, review.findingCount]),
        [[2, 2]],
      );
    }).pipe(Effect.provide(reviews({ method: "service-key", http: devinApi([]), execute }))),
  );
});

describe("DevinReviews.progress", () => {
  it.effect("follows the running review until it ends, then lets status re-read Devin", () => {
    const seen: Array<string> = [];
    const runningJobs = {
      jobs: [{ ...jobs.jobs[0], job_id: "job-2", status: "running", versions: [] }],
    };
    let polls = 0;
    const app = (path: string): readonly [number, unknown] => {
      if (path.endsWith("/jobs")) return [200, runningJobs];
      polls += 1;
      return polls === 1
        ? [200, { status: "running", iterations: [{ tool_calls: [{ name: "clone" }] }] }]
        : [200, { status: "completed", iterations: [{ tool_calls: [{ name: "clone" }] }] }];
    };
    return Effect.gen(function* () {
      const service = yield* DevinReviews.DevinReviews;
      yield* service.status({ url: PR_URL });
      const fiber = yield* service
        .progress({ url: PR_URL })
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const emitted = yield* Fiber.join(fiber);
      assert.deepStrictEqual(
        emitted.map((progress) => [progress?.jobId, progress?.status]),
        [
          ["job-2", "running"],
          ["job-2", "completed"],
        ],
      );
      assert.deepStrictEqual(
        seen.filter((path) => path.endsWith("/lifeguard-progress/job-2")).length,
        2,
      );
      yield* service.status({ url: PR_URL });
      assert.strictEqual(seen.filter((path) => path.startsWith("/v3/")).length, 2);
    }).pipe(Effect.provide(reviews({ http: devinApi(seen, app, "running") })));
  });

  it.effect("reports no progress with a service key, without calling Devin", () => {
    const seen: Array<string> = [];
    return Effect.gen(function* () {
      const emitted = yield* DevinReviews.DevinReviews.use((service) =>
        Stream.runCollect(service.progress({ url: PR_URL })),
      );
      assert.deepStrictEqual(emitted, [null]);
      assert.deepStrictEqual(seen, []);
    }).pipe(Effect.provide(reviews({ method: "service-key", http: devinApi(seen) })));
  });
});
