# Apples to Oranges

[GitHub repository](https://github.com/Driedsandwich/apples-to-oranges) · [Live demo](https://driedsandwich.github.io/apples-to-oranges/)

Apples to Oranges helps students, researchers and data analysts check two public-statistics CSVs (comma-separated tables) before joining them. A spreadsheet lookup or standard merge can pair rows by place name. Apples to Oranges also checks the measurement unit, denominator (the population a rate divides by), reference year, age band and geographic level, such as district or country. It flags rows that are missing a match or match more than once, and blocks the join until the reviewer resolves the conflicts. After the join, the app can export the result and two scripts to reproduce it.

![Apples to Oranges showing the six-row join result, recorded choices and the export panel](screenshots/04-joined.png)

## Run the web app

Use Node.js 22.12 or later and npm. Run these commands from the repository root.

```sh
npm ci
npm run build
npm run dev
```

Open the local address printed by Vite. The built-in 2025 district survey and 2021 census example loads automatically. Both sources report at the district level.

1. In the **Conflicts** table, select the following option in each conflict row and click **Record choice** in that row.

   | Conflict row | Option |
   | --- | --- |
   | Unit | **Keep source units** |
   | Denominator | **Keep source measures separate** |
   | Year | **Keep source years** |
   | Age band | **Keep source age bands** |
   | Place name (Westport and West Port) | **Confirm these are the same place** |

2. When the app shows **Ready to join**, click **Join** in **Export** to produce six matched district rows. Click **Joined CSV** to download them. The output preserves both sources’ units, populations, years and age bands.
3. To try your own files, click **Replace CSVs**, select both files, and click **Audit CSVs**.

`npm run build` writes the static site to `dist/` with relative asset URLs. To publish it, set **Settings → Pages → Source** to **GitHub Actions** in the repository. The workflow builds and deploys `dist/` on a push to `main`.

## Run the command-line example

After installing dependencies, run these commands from the repository root. The core build creates `dist-core/` for the command-line interface (CLI) and the MCP server.

```sh
npm run build:core
node dist-core/cli.js audit examples/year-mismatch-left.csv examples/year-mismatch-right.csv
node dist-core/cli.js safe-join examples/year-mismatch-left.csv examples/year-mismatch-right.csv --choices examples/year-mismatch-choices.json --out-dir example-output
```

The audit finds one shared year, 2021. The bundled choices file restricts both sources to that year, so the join writes one matched row. The command creates `example-output/` in the repository root with `joined.csv`, `join.duckdb.sql`, `join.py`, `report.json` and `choices.json`. For another run, give `--out-dir` a new directory name under an existing parent.

After `npm run build:core`, run `node dist-core/cli.js --help` to see all arguments. The CLI and MCP can each accept an optional metadata sidecar per CSV. A sidecar is a separate JSON file with column names or facts missing from the headers or rows, such as the reference year, age band or base population. See [example files and choices](examples/README.md), [a metadata sidecar](examples/explicit-metadata.json) and the [audit report schema](report.schema.json).

## Start the MCP server

Model Context Protocol (MCP) is a standard way for AI assistants to call local tools.

After installing dependencies, run these commands from the repository root.

```sh
npm run build:core
node dist-core/mcp.js
```

The server waits for a client on standard input and sends protocol responses on standard output. In an MCP client's JSON configuration, add an entry like this under `mcpServers` and set `cwd` to your checkout's absolute path. Relative file arguments resolve from the server's working directory. If your client lacks a working-directory setting, use absolute paths for the server script and for the CSV and metadata files in tool calls.

```json
{
  "mcpServers": {
    "apples-to-oranges": {
      "command": "node",
      "args": ["dist-core/mcp.js"],
      "cwd": "/absolute/path/to/checkout"
    }
  }
}
```

Call `audit_table_join` with the bundled year-mismatch CSVs. Both tools accept `leftCsv` and `rightCsv` and optional sidecar paths `leftMetadata` and `rightMetadata`.

```json
{
  "name": "audit_table_join",
  "arguments": {
    "leftCsv": "examples/year-mismatch-left.csv",
    "rightCsv": "examples/year-mismatch-right.csv"
  }
}
```

Read `structuredContent`, the JSON data field in the MCP tool response. In this example, `tables` lists 2020 and 2021 on the left and 2021 and 2022 on the right. The `flags` array reports `year_mismatch` and `unmatched_keys`, and `candidateRowCount` is 1. The left 2020 row and right 2022 row have no partner.

Show the flags to a human reviewer. If the reviewer approves comparing 2021 only, pass the reviewer's decision as `choices` to `safe_join`.

```json
{
  "name": "safe_join",
  "arguments": {
    "leftCsv": "examples/year-mismatch-left.csv",
    "rightCsv": "examples/year-mismatch-right.csv",
    "choices": { "restrictYear": 2021 }
  }
}
```

`restrictYear` filters both tables before matching, so this single choice resolves both flags. The returned `structuredContent` has `status: "joined"`, `joinedRowCount: 1` and `artifacts` containing the CSV, SQL and Python text. A blocked join returns `status: "blocked"` with `openFlags` and any `choiceErrors`. For otherwise valid data with unmatched rows, a reviewer can explicitly omit those rows with `"choices": { "unmatched": "drop" }`. That choice resolves the unmatched-row flag only.

## Replay a browser export

Use Python 3 for the Python script and the DuckDB command-line client for SQL. Install the client separately and check that `duckdb --version` works before replaying the SQL.

After clicking **Join**, use the **DuckDB SQL** and **Python script** buttons in **Export** to download `join.duckdb.sql` and `join.py`. Use the **survey.csv** and **census.csv** buttons in the same panel to download the reviewed inputs. The browser uses those download names even for replacement files, so keep the downloaded names and put both source CSVs in the directory with both scripts.

From that directory, run either or both commands.

```sh
duckdb -csv -header < join.duckdb.sql > replayed-sql.csv
python3 join.py > replayed-python.csv
```

The scripts check a fingerprint of each source file's exact contents so edits or reordered rows cannot silently change the result. A mismatch stops the replay. After verification, each script joins the same pairs of data rows selected during the review.

## Supported choices and limits

- The app processes UTF-8 CSVs that fit in memory and audits one measure per table. In a one-to-one match, each row in one source pairs with at most one row in the other. The row key is the set of fields used to match observations, such as place, year and age band.
- Keep the two sources’ units, populations, years or age bands in separate output columns for a side-by-side comparison. To compare a common scope, filter both tables to the same reference year or the same exact age band when both contain it.
- Convert rate units such as percent and per 1,000 when both rates use the same base population. To express a rate against a different population, the source table must supply both population counts, and a reviewer must verify that the counted events also apply to the target population. See the [unit conversion and population rebasing examples](examples/README.md).
- Human reviewers are responsible for verifying measure definitions, place identity, boundaries and population counts. Duplicate row keys and incompatible geographic levels require corrected inputs. Aggregation, redistribution across age bands and reconciliation of boundaries also require changes to the source data.
- CSVs opened in the browser stay in the browser. Reloading resets the session. The CLI and MCP accept JSON metadata sidecars.

## Tests

Run `npm run check` and `npm test` from the repository root. The core tests use Python 3 and the DuckDB npm development dependency. With Chromium installed for Playwright, run `npm run test:e2e` to test the static build at `/apples-to-oranges/` and retake the screenshots. Set `APPLES_TO_ORANGES_CHROMIUM` to the executable path to use an existing Chromium installation.

## AI disclosure

Gemini 4 Carbon, Gemini 4 Hydrogen and Grok 4.7 generated the candidate ideas, and Claude Opus 5.5, GPT-6.2 Sol, Grok 4.7 and Gemini 4 Hydrogen scored them; Gemini 4 Carbon proposed this idea. Codex (GPT-6.2 Sol) wrote the code, tests and screenshots. Claude (Opus 5.5) wrote the build instructions and reviewed the results. The scoring was used to select project ideas for submission to the buildathon. The participant (the person submitting this project) decided to enter, chose to submit the ideas that passed this selection, and is responsible for the final submission.

[MIT license](LICENSE)
