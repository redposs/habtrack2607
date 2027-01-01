# State foundation: offline development

This branch adds an isolated JSON-state migration prototype and synthetic tests.
It is not integrated into the web app. It has no database client, writes,
network calls, deployment jobs, or credentials. Existing index.html, Supabase
migrations and functions are untouched.

## Run locally

Node 24 (built-in test runner, no package install):

    node --test tests/state/*.test.mjs

The existing smoke workflow stays unchanged. The new pull-request workflow
runs only unit tests with read-only repository permission, no deployment.
A pull request or branch must not be used as a live deployment target.

## State shape and scope

Existing catalog IDs are retained as `id` (logical habitId/optionId). Options
and habits have an `active` or `archived` status. The v2 entries map
`entries[day][habitId]` contains the date, stable IDs, point/name/label/category
snapshots, provenance and quality issues. Legacy points are reconstructed using
strictly ordered, dated history; ambiguous histories or missing references
preserve the original IDs/catalog values and yield unknown points, not zero.
Current catalog names are not asserted to be original historical labels.
Explicit legacy null entry placeholders are retained in migration metadata
rather than treated as observations. Unknown JSON extensions are retained;
structural errors, unsafe keys or non-JSON inputs stop conversion without
modifying the source. v2 read is idempotent and archival changes only the
catalog, not snapshots.

`revision:null` means an offline draft that is not eligible for persistence.
Server-assigned revision, server-side schema and writer restrictions, CAS,
application integration, KPI redesign, import behavior and any production
migration are intentionally outside this phase. The code does not save data
or provide a database authorization boundary. Do not treat validation here
as proof of live schema or RLS behavior.

## Legacy inventory / follow-on constraints

Base source commit: 3e9d584fddce945d47283f51889a0b13738433db.
index.html:640–748 initial state, seed, load and deferred full-document save;
688 Happiness; 984 option toggle; 1713–1794 catalog edits and deletion;
1797 reset; 1909 media linkage; 2270/2303 media editing/deletion;
2410–2425 automatic activity habit/deduplication; 2483 disconnect.
State fields observed: habits, entries, happiness, media, mediaLog, garmin;
unknown extensions preserved by the prototype.
Existing health tables are separate (health_data, health_connections);
existing health-import, garmin-sync and media-search integrations unchanged.
Future persistence work must inventory async/queued writes, direct API access
and legacy clients and require server-side version/CAS and ownership checks.

The original app_state CREATE TABLE is not present in the repository. The
existing app_state RLS migration changes a policy, not the table definition.
The TEMP fixture in tests/db is an explicitly incomplete offline draft, not
a deployable migration. A live metadata/restore comparison must be separately
authorized and completed before any release. Docker/Supabase CLI/psql were not
on PATH in the implementation executor; no database or edge tests are claimed.
Use a properly isolated local stack or separately approved test project in the
next step; never connect these fixtures to a production URL.

Fixtures contain only fabricated records. Do not add real exported state,
credentials, personal data or production environment files.

Read validation preserves legacy-invalid catalog values rather than repairing
them: `report.catalogIssues` flags missing labels/name or invalid points/history
and individual unknown entry points carry issue codes. This is not a writer
validation gate: strict catalog mutation validation and unresolved issue
disposition are required before persistence. New captured entry representations
are validated for known captured snapshots, revision, and strict UTC timestamp.
Media identity is validated; media metadata and historical link targets are
retained, not silently deleted or rewritten.
