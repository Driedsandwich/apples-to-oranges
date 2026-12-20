# Apples to Oranges

[GitHub repository](https://github.com/Driedsandwich/apples-to-oranges) · [Live demo](https://driedsandwich.github.io/apples-to-oranges/) · [Demo video](https://youtu.be/xoYsYSqu9As)

Apples to Oranges helps students, researchers and data analysts check two public-statistics CSVs (comma-separated tables) before joining them. A spreadsheet lookup or standard merge set up to match by place name can pair rows whose figures describe different populations or years. Apples to Oranges checks the measurement unit, denominator (the population the rate is based on), reference year, age band and geographic level, such as district or country. It flags missing and ambiguous matches and blocks the join until the reviewer resolves the conflicts. After the join, the app can export the result and two scripts to reproduce it.

![Apples to Oranges showing the six-row join result, recorded choices and the export panel](screenshots/04-joined.png)

## Run the web app

Use Node.js 22.12 or later and npm. From the repository root, install dependencies with `npm ci` after cloning or when the lockfile changes. Run `npm run dev` to start the local development server.

```sh
npm ci
npm run dev
```

Open the URL labeled `Local` in the terminal output from Vite, the development server. The built-in 2025 survey and 2021 census example loads automatically. Both sources report at the district level.

1. In the **Conflicts** table, choose the option below from each row's drop-down menu. Click **Record choice** in each row to save the selection for this join.

   | Conflict row | Option |
   | --- | --- |
   | Unit | **Keep source units** |
   | Denominator | **Keep source measures separate** |
   | Year | **Keep source years** |
   | Age band | **Keep source age bands** |
   | Place name (Westport and West Port) | **Confirm these are the same place** |

2. When the app shows **Ready to join**, click **Join** in **Export** to produce six matched district rows. Click **Joined CSV** to download them. Each row puts the two figures for a district side by side and preserves the unit, population, year and age band needed to interpret each figure.
3. To try your own files, click **Replace CSVs**, select both files, and click **Audit CSVs**.

## Run the command-line example

After installing dependencies, run these commands from the repository root. The core build creates `dist-core/` for the command-line interface (CLI) and the MCP server.

```sh
npm run build:core
node dist-core/cli.js audit examples/year-mismatch-left.csv examples/year-mismatch-right.csv
node dist-core/cli.js safe-join examples/year-mismatch-left.csv examples/year-mismatch-right.csv --choices examples/year-mismatch-choices.json --out-dir example-output
```

The audit finds one shared year, 2021. The bundled choices file restricts both sources to that year, so the join writes one matched row. The command creates `example-output/` in the repository root with `joined.csv`, `join.duckdb.sql`, `join.py`, `report.json` and `choices.json`. The CLI refuses an existing output directory to protect its contents from being overwritten. For another run, give `--out-dir` a new directory name under an existing parent.

After `npm run build:core`, run `node dist-core/cli.js --help` to see all arguments. The CLI and MCP can each accept an optional metadata sidecar per CSV. A sidecar is a separate JSON file that identifies columns or supplies details such as the reference year, age band or denominator. To pass a sidecar to either CLI command, use `--left-meta FILE` for the first CSV or `--right-meta FILE` for the second. See [example files and choices](examples/README.md), [a metadata sidecar](examples/explicit-metadata.json) and the [audit report schema](report.schema.json).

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

The server exposes two tools. Use `audit_table_join` to report conflicts and `safe_join` to attempt the join with a reviewer's choices. Both accept CSV paths `leftCsv` and `rightCsv`, plus optional sidecar paths `leftMetadata` and `rightMetadata`. Start by calling `audit_table_join` with the bundled year-mismatch CSVs.

```json
{
  "name": "audit_table_join",
  "arguments": {
    "leftCsv": "examples/year-mismatch-left.csv",
    "rightCsv": "examples/year-mismatch-right.csv"
  }
}
```

Read `structuredContent`, the JSON data field in the MCP tool response. In this example, `tables` lists 2020 and 2021 on the left and 2021 and 2022 on the right. The `flags` array reports `year_mismatch` and `unmatched_keys`. The `candidateRowCount` counts the pairs the audit found with exactly one matching row from each table. Here it is 1, because only the two 2021 rows match on place, year and age band. The left 2020 row and right 2022 row have no partner.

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

After clicking **Join**, use the **DuckDB SQL** and **Python script** buttons in **Export** to download `join.duckdb.sql` and `join.py`. Use the **survey.csv** and **census.csv** buttons in the same panel to download the reviewed inputs. The browser exports the first and second inputs under those names even when you supply your own CSVs using **Replace CSVs**. Put both inputs beside the script you want to run and keep their downloaded names, which the scripts use to find the files.

From that directory, run either or both commands.

```sh
duckdb -csv -header < join.duckdb.sql > replayed-sql.csv
python3 join.py > replayed-python.csv
```

The scripts store the data row numbers for each pair accepted during the review. The numbering starts at the first data record after the header. A record can span multiple lines. Each script computes a SHA-256 hash, a fixed-length fingerprint of the exact bytes of each input file, and compares it with the value stored at export. If either fingerprint differs, the script stops so an edit or reorder cannot cause it to join different rows.

## Supported choices and limits

- The app processes UTF-8 CSVs that fit in memory and audits one value column per table. It looks for a single header that identifies a measure, such as one containing `percent`, `rate` or `count`. It can also use the only column left after identifying fields such as place, year, age band, unit and denominator. If several columns could hold the measure, name the intended header as `valueColumn` in a CLI or MCP metadata sidecar.
- The row key is the set of fields used to match observations, such as place, year and age band. In a one-to-one match, each row in one source pairs with at most one row in the other.
- The options to keep each source's units, populations, years or age bands retain that context in separate output columns. If both tables contain an exact shared year or age band, the reviewer can choose to filter both sources to that year or age band before matching.
- The app can convert between units such as percent and per 1,000 when both rates use the same denominator, also called the base population. To express a rate against a different population, the source table must contain both population counts. The reviewer verifies both counts and confirms that the counted events also apply to the target population. See the [unit conversion and population rebasing examples](examples/README.md).
- Human reviewers verify measure definitions, place identity, boundaries and population counts. Duplicate row keys and incompatible geographic levels require corrected inputs. Combining observations, redistributing counts across age bands or remapping figures to a shared set of geographic boundaries also requires changes to the source data.
- CSVs opened in the browser stay in the browser. Reloading resets the session. The CLI and MCP accept JSON metadata sidecars.

## Tests

From the repository root, run `npm run check` for the TypeScript check and `npm test` for the core tests. The core tests need Python 3 and the DuckDB development dependency installed by `npm ci`.

To run the Playwright browser tests, install Chromium once with `npx playwright install chromium`, or set `APPLES_TO_ORANGES_CHROMIUM` to the executable path of an existing Chromium installation. Chromium is needed here only for Playwright. Run `npm run test:e2e` to build the static site, test it at `/apples-to-oranges/` and retake the screenshots.

## Publish on GitHub Pages

Run `npm run build` when you need a local copy of the static site. The command writes `dist/` with relative asset URLs.

To publish your own copy, open **Settings → Pages → Source** in your fork or copy of the GitHub repository and select **GitHub Actions**. The included **Deploy to GitHub Pages** workflow builds and deploys `dist/` on pushes to `main`.

## AI disclosure

Gemini 4 Carbon, Gemini 4 Hydrogen and Grok 4.7 generated the candidate ideas, and Claude Opus 5.5, GPT-6.2 Sol, Grok 4.7 and Gemini 4 Hydrogen scored them; Gemini 4 Carbon proposed this idea. Codex (GPT-6.2 Sol) wrote the code, tests and screenshots. Codex (GPT-6.2 Sol) also wrote the README, the Devpost text and the program that renders the demo video from captures of the running app. Gemini 4 Neon suggested readability edits to the Devpost text, and GPT-6.2 Sol and Claude (Opus 5.5) checked them against the original wording. Edits that changed the meaning were not used. Claude (Opus 5.5) wrote the build instructions and the video script, reviewed the results and made small documentation fixes. The narration is a synthetic voice (Kokoro). AI reviewers (Claude Opus 5.5, DeepSeek V4.1 Flash, Qwen4 35B A3B and Cursor Composer 2.5) read the drafts and flagged unclear parts. The scoring helped select this project for submission to the hackathon's SHIP buildathon track. The participant (the person submitting this project) decided to enter, chose to submit the ideas that passed this selection, and is responsible for the final submission.

[MIT license](LICENSE)
