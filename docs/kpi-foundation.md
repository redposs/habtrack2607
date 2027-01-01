# Offline KPI foundation

This is a non-writable analytical library, not integrated into index.html.
No API, database connection, credentials, clock, import adapter, or deployment.
Run with Node 24 (no package install):

    node --test tests/state/*.test.mjs tests/kpi/*.test.mjs

## Inputs and result contract

* Civil journal date labels YYYY-MM-DD and half-open ranges `{start,end}`.
  The caller supplies explicit `today` (habit/wellbeing) or `asOf` (health/media)
  from the configured journal timezone; no implicit UTC/device date assignment.
  Calendar utilities use date-label arithmetic, not elapsed local 24-hour time.
  The initial IANA timezone Europe/Berlin is provisional, not converted here.
* Habit/wellbeing functions accept the offline validated v2 state. No source
  object is mutated. Filters are `{habitIds?,optionRefs?:[{habitId,optionId}]}`;
  omitted means all, explicit empty means none. Option IDs are scoped to habit.
  All official period KPIs use elapsed days; today returned separately as
  provisional and future ignored. Full completed periods may have different
  lengths, explicitly returned. Running comparisons automatically use the
  shorter common elapsed calendar duration. Range limits fail explicitly.
* Null means unavailable, never zero. Complete observed net zero is numeric 0.
  Missing rows do not carry a plotted cumulative score. Unknown historical
  points render official totals/averages and subsequent cumulative scores
  incomplete; known subtotal remains explicitly separate. Coverage is a
  fraction [0,1] of elapsed days, not a goal quota; null on empty elapsed window.
* Strict like-for-like includes only selected habits whose observed option-ID
  sets match across periods and have the same documented captured revision
  and point value. If an option is only observed in one period, or any revision/
  point is unknown or differs, exclude that habit and report why. It compares
  documented observations, not proof of entire catalog availability on missing
  days (availabilityOnMissingDays=not_verified). Migrated legacy points alone
  cannot establish strict version comparability. Overall metrics stay available
  separately; no reweighting, no invented version history.
* Happiness: actual 1–10 observations; roll over seven calendar labels including
  the observation date, configurable provisional minimum 3. Distribution and
  weekdays report observed n only; weekday suppression threshold is optional
  (no approved default threshold; one is descriptive only). Historical
  references require an explicit prior range ending no later than observation
  day; optional same-weekday subset. No lookahead.
* Insights: explicit yes/no/unknown groups supplied from documented semantic
  evidence (never inferred from sign or missing entry); separate presence mode
  requires independently eligible journal dates and labels with_entry vs
  without_entry, not occurrence/non-occurrence. Targets use explicit day-value
  map with null for missing. Pair t or t+1 only inside window, today's pairs
  counted separately as provisional, default last 90 journal days including
  today. Group size min5 provisional, configurable; means suppressed for groups
  below threshold and difference only when both qualify. No causal/significance
  claim. Exclusion counts describe pairs, not hidden zero values.
* Health adapters must supply normalized metric, unit, source, day convention
  and completeness per daily observation. No cross-source averaging/date shifts.
  Reference 60 calendar labels prior to observation, >=14 complete observations,
  mean ±1.5 population SD, lower bound 0 (existing method; not clinical advice).
  Sport expects canonical activity ID and source, distance km, elapsed seconds,
  optional elevation gain m and pulse bpm, uses deduped activities, pace/speed
  and monthly medians separately by sport. No guessed cross-device identity,
  matching tolerances or P5–P95. Today's data separate from historical mean/
  months. Adapter/source mapping, completeness and deduplication validation
  remain integration work.
* Media uses canonical media ID, type book/movie/tv, explicit done status/end
  date and dated link records with source. Count unique documented days per
  type, not unobserved consumption or work length. Orphan links counted, not
  fabricated. Own rating uses explicit scale/source; paired comparison
  normalizes consistent documented scales to 0–100 (difference in points on
  that normalized scale, not change in % or proof of scale equivalence).
  Timestamp/versioned rating history is absent; supplied current ratings on
  selected completed works are used, not reconstructed historical ratings.
  Work volume is not inferred; consumptionVolume is null pending explicit
  progress records. Today's counts separate.

## Exports

calendar.mjs: date operations, range helpers, equalElapsedRanges.
habits.mjs: habitMetrics, dailyHabitScore, compareHabitPeriods, strictLikeForLike.
wellbeing-insights.mjs: KPI_START_VALUES, happinessMetrics, happinessReference,
insightGroups, presenceGroups.
health-media.mjs: dailyHealthSeries, healthReference, sportSummary, mediaSummary.

The new functions are not wired into the live UI. The test-only PR workflow
adds the KPI unit suite; the existing static smoke workflow remains unchanged.
No migration, network, CI deployment or production access. Real data mappings,
partial source days, actual DB and security gates still require verification.
