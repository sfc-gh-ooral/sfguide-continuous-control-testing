# Build guide: Continuous Control Testing

How this pack is put together, how its numbers are defined, and how to adapt it to your own controls and source data with Cortex Code (CoCo). To install and run it, see the [README](README.md). The synthetic data and its planted stories are described in [data/README.md](data/README.md).

## Outcome and users

Risk and audit teams test controls on small quarterly samples, then lose days telling a real control failure from a bad data feed. This pack tests the full population every month, groups exceptions by root cause, checks the feed with data metric functions, and keeps evidence an examiner can recount.

| User | Screen | Decision they make in the app |
|---|---|---|
| Control tester | Control coverage, Exception queue | Whether each exception cluster is a true issue, a data issue, or an accepted risk |
| Control owner | Exception detail | What to remediate, based on the evidence row and the feed quality for that month |
| Risk operations lead | Triage assistant | Which team each intake ticket goes to, and which tickets are duplicates |
| Internal audit or examiner | Evidence pack | Whether a month's results can be reproduced from the run's query ID and a Time Travel recount |

## Architecture

```mermaid
flowchart LR
  subgraph src [Source data]
    csv[Synthetic CSVs in this repo]
  end
  subgraph sf [Snowflake: CONTROL_TESTING_DEMO]
    git[Git repository SRC.CCT_REPO] --> srct[SRC tables: USER_ACCESS, WIRE_PAYMENTS, LOAN_FILES, CHANGE_TICKETS]
    ctl[CTRL.CONTROLS: population and exception SQL] --> runner[RUN_CONTROL_TESTS procedure]
    task[MONTHLY_CONTROL_TESTS task] --> runner
    srct --> runner
    dmf[APPROVER_2_NULL_PCT and scheduled DMFs] --> runner
    runner --> runs[TEST_RUNS and EXCEPTIONS]
    runner --> fq[FEED_QUALITY]
    runs --> roll[EXCEPTION_ROLLUP dynamic table]
    runs --> sv[EXCEPTIONS_SV semantic view]
    fq --> sv
    docs[CONTROL_PROCEDURES] --> search[CONTROL_PROCEDURES_SEARCH]
    sv --> agent[TRIAGE_AGENT]
    search --> agent
    tools[CHECK_FEED_QUALITY and LOOKUP_TABLE_METADATA] --> agent
    logs[DISPOSITION_LOG, TRIAGE_LOG, WORK_ITEMS]
  end
  subgraph appLayer [App]
    data[lib/cct-data.ts] --> mock[Sample: lib/sample/data.json]
    data --> live[Live: lib/live-data.ts via snowflake-sdk as CCT_DEMO_ROLE]
  end
  csv --> git
  live --> roll
  live --> runs
  live --> agent
  live --> logs
  live --> task
```

| Snowflake capability | Where it's used |
|---|---|
| Git repository and stage | Loads the CSVs from this public repo, with no file upload |
| Stored procedure and task | `RUN_CONTROL_TESTS` runs every automated control for one month; `MONTHLY_CONTROL_TESTS` calls it (created suspended; the app runs it with `EXECUTE TASK`) |
| Data metric functions | Scheduled `NULL_COUNT` and `ROW_COUNT` on `WIRE_PAYMENTS`; custom `APPROVER_2_NULL_PCT` per feed batch |
| Dynamic table | `EXCEPTION_ROLLUP`: latest run per control and month, exception rate, open count |
| `AI_COMPLETE` | Exception explanation and suggested disposition |
| `AI_CLASSIFY`, `AI_SIMILARITY` | Ticket category and duplicate ranking in the Triage assistant |
| Semantic view, Cortex Search, Cortex Agent | `EXCEPTIONS_SV`, `CONTROL_PROCEDURES_SEARCH`, and `TRIAGE_AGENT` with read-only custom tools |
| Time Travel | 30-day retention on `SRC`; the evidence pack recounts the source table `AT(TIMESTAMP => run_ts)` |

**Controls are data.** Each automated control is a row in `CONTROLS` with a `population_sql` and an `exception_sql`. The exception query takes the period start and end as bind variables and returns `record_id`, `cluster_key` (the root-cause grouping, such as a feed batch or system), `severity`, and a `detail` object. The runner records the population count, the exception count, and the query ID of each test in `TEST_RUNS`, so evidence comes from the run itself.

**Data issue or control failure.** For every wire feed batch in the month, the runner snapshots the batch into a temporary table and calls `APPROVER_2_NULL_PCT` on it (ad-hoc DMF calls don't accept a filtered subquery). A batch is flagged when its null rate is above 10% and more than five times the trailing baseline of earlier, non-anomalous months.

**People decide.** The app connects as `CCT_DEMO_ROLE` with secondary roles off and bind variables for every statement. The agent's tools are read only; `DRAFT_WORK_ITEM` exists but isn't attached. Every disposition needs a note, and every AI classification, duplicate link, and route goes through Approve, Edit, or Reject, recorded in `DISPOSITION_LOG` and `TRIAGE_LOG`.

## KPIs

| KPI | Definition | Formula | Source | Screen | On the synthetic data |
|---|---|---|---|---|---|
| Records tested | Population tested by automated controls in the latest month | Sum of `population_count` over automated controls' latest runs | `TEST_RUNS`, `EXCEPTION_ROLLUP` | Control coverage | 1,930 in October |
| Old sample size | Records the prior quarterly samples checked for the same controls | Sum of `prior_sample_size` over automated controls | `CONTROLS` | Control coverage | 230 |
| Exceptions per control and month | Exceptions found by the latest run | `exception_count` | `TEST_RUNS`, `EXCEPTION_ROLLUP` | Control coverage, Period ribbon | PY-01: 5 in July, 92 in August (story 3) |
| Exception rate | Exceptions over population | `ROUND(100 * exception_count / NULLIF(population_count, 0), 3)` | `EXCEPTION_ROLLUP` | Control coverage | — |
| Open exceptions | Exceptions with no disposition | `COUNT_IF(disposition IS NULL)` | `EXCEPTIONS`, `EXCEPTION_ROLLUP` | Control coverage, Exception queue | — |
| Approver 2 null rate | Share of wires over $250,000 in a batch with no second approver | `ROUND(100 * COUNT_IF(approver_2 IS NULL) / NULLIF(COUNT(*), 0), 2)` where `amount_usd > 250000` | `APPROVER_2_NULL_PCT`, `FEED_QUALITY` | Exception queue, Exception detail | `WIRE-202608-03`: 91% against a 0.64% baseline (story 3) |
| Feed anomaly | Batch flagged as a data problem | `metric_value > GREATEST(10, 5 * baseline_value)` | `FEED_QUALITY` | Exception queue | `WIRE-202608-03` flagged (story 3) |
| Duplicate score | Similarity between two intake tickets | `ROUND(AI_SIMILARITY(text, title || '. ' || description), 3)` | `WORK_ITEMS` | Triage assistant | WI-0101 to WI-0103 rank each other first, 0.72 to 0.76 in Sample mode (story 4) |

Dashes mean the value isn't a planted story; read it in the app. Sample mode replays a live run, so AI outputs in Live mode can differ slightly. Unrelated tickets can score almost as high as duplicates, so the app ranks candidates and the reviewer picks the original. Stories 1 and 2 (orphaned access, self-approved wires) are described in [data/README.md](data/README.md).

## Build it with CoCo

Open the cloned repository in Cortex Code and work through these phases. Each ends with a check.

1. **Understand the pack.** "Walk me through this repo: how `RUN_CONTROL_TESTS` uses the SQL in `CONTROLS`, how feed quality is measured, and how the app reads data in Sample and Live mode."
   Done when you can explain how a data issue is told apart from a control failure.
2. **Deploy it as-is.** Follow the README's Live mode steps, then: "Show PY-01 exceptions by month and the August feed batch null rates."
   Done when the values match the KPI table above and **Run tests now** adds a run with a query ID.
3. **Map your data.** "Using the Map your data table in BUILD-GUIDE.md, map my access, payments, lending, and change tables to the `SRC` tables as views. Don't change any source objects."
   Done when the views return rows with the pack's column names.
4. **Adapt the controls.** "Turn my existing control test SQL into rows in `CONTROLS` with population and exception queries that take the period as bind variables, and add a data metric function for each source feed."
   Done when every automated control runs for one month and the KPI table matches your definitions.
5. **Tighten governance.** "Split `CCT_DEMO_ROLE` into an owner role and a least-privilege app role, give testers and auditors read-only access where they need it, and keep every AI action behind human approval."
   Done when the app role can't change control SQL or source tables.
6. **Validate.** Run the checks below before anyone relies on it.

## Map your data

| Pack table.column | Meaning | Your source | Notes |
|---|---|---|---|
| `TERMINATIONS.employee_id`, `term_date` | HR terminations | | AC-01 looks for access kept 30 or more days after |
| `USER_ACCESS.employee_id`, `system_name`, `entitlement`, `is_privileged` | Entitlements | | Privileged access drives AC-02 and severity |
| `USER_ACCESS.granted_date`, `revoked_date`, `last_certified_date` | Access dates | | Point-in-time; recertification is due every 90 days |
| `WIRE_PAYMENTS.amount_usd`, `initiator_limit_usd`, `initiated_by` | Wire amount and initiator | | Thresholds for PY-01 and PY-02 |
| `WIRE_PAYMENTS.approver_1`, `approver_2`, `value_date` | Approvals | | Null `approver_2` drives the feed check |
| `WIRE_PAYMENTS.feed_batch_id` | Load batch | | Cluster key and the unit the DMF measures |
| `LOAN_FILES.has_appraisal`, `has_income_verification`, `has_signed_note`, `funded_date` | Loan documents | | LN-01 |
| `LOAN_FILES.rate_pct`, `rate_floor_pct`, `rate_exception_approved` | Pricing | | LN-02 |
| `CHANGE_TICKETS.change_type`, `approved_ts`, `deployed_ts`, `post_review_date` | Change records | | CM-01 and CM-02 |
| `CONTROLS.prior_sample_size`, `owner_id`, `test_method` | Control library | | Sample size feeds the coverage comparison |
| `WORK_ITEMS.title`, `description`, `routed_team` | Intake tickets | | Classified, compared, and routed |

## Validate

- **Reconcile.** Rerun one month of each control your team already tests by hand and compare the exception count and the records. Investigate any record that appears in only one result.
- **Check the feed rule.** Load a batch with a known defect and confirm it's flagged; then confirm a normal month raises no anomaly.
- **Check the evidence.** For one run, open the query ID in query history and recount the source table with Time Travel; both should match the evidence pack.
- **Review the limitations.** Read the README's Known limitations, including DMF reporting delay and the 30-day Time Travel window, and decide which ones matter for your rollout.
