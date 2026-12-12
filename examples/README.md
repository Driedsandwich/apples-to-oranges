# Example data

All figures and table pairings are made up for Apples to Oranges. Each pair has a `-left.csv` and a `-right.csv`. Where the app supports a decision, a choices file shows how to record it.

| Filename prefix | What the pair demonstrates |
| --- | --- |
| `unit-mismatch` | Percent versus a rate per 1,000 with the same base population |
| `denominator-mismatch` | Rate per 1,000 births versus percent of total population, with source and target counts for an example rebase |
| `year-mismatch` | Two year ranges with only 2021 in common |
| `non-nested-age-bins` | Ages 15–24 versus 18–25, with 25–34 shared |
| `geography-level-mismatch` | A country and region sharing a name |
| `unmatched-keys` | Case and punctuation normalization, accent and Cyrillic transliteration, and one unmatched island on each side |
| `duplicate-keys` | The same observation repeated in the right table |

`explicit-metadata.csv` and `explicit-metadata.json` show how a JSON metadata sidecar identifies columns and supplies a constant year and age band for a CSV with generic headers.

The browser starts with [survey.csv](survey.csv) and [census.csv](census.csv). [comparison-choices.json](comparison-choices.json) keeps both source contexts and approves the Westport spelling pair. The export has six matched district rows.
