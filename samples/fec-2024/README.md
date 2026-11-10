# FEC 2024 sample (real data)

Federal Election Commission bulk files for the 2023-2024 cycle, downloaded 2026-11-09 from fec.gov/data/browse-data/?tab=bulk-data. Public domain. Trimmed to the columns below; street addresses dropped.

| File | Source | Rows |
|---|---|---|
| candidates.csv | Candidate master (cn24) | 9,796 |
| committees.csv | Committee master (cm24) | 20,937 |
| candidate_committee_linkage.csv | Candidate-committee linkages (ccl24) | 8,619 |
| candidate_summary.csv | All candidates summary (weball24): id, name, party, total receipts, total disbursements, cash on hand at close, coverage end | 3,857 |

The summary file has no header on fec.gov; its columns are named from the FEC data dictionary layout (fields 1, 2, 5, 6, 8, 11, 28).

`questions.yml` and `expected.yml` were written before the tool ran on these files, so this sample is a held-out check, not something the rules were tuned on.
