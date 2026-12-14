# Demo data (fictional)

Twelve invented encounters in the Health Data Nexus table format. Nothing here is copied or derived from rows in Health Data Nexus. `DEMO0001` is the organizers' Mr. Shah scenario; the other eleven were written by hand in `make_demo_data.py`.

Regenerate with `python demo_data/make_demo_data.py`.

Past chart records for these cases (also invented) are written by `python demo_data/make_chart_bundles.py` into `chart/data/demo_cases_bundle.json`. `DEMO0001` uses Mr. Shah's existing records and `DEMO0004` has none on purpose.

- The eight clinical tables have the same columns and category spellings as the real ones.
- There is no `labels.csv`: nobody here has an outcome. `scenarios.csv` (not an HDN table) says what each case is meant to show.
- The notes are full prose with denials ("denies chest pain", "no fever or cough"). The training keyword patterns do not handle denials, so do not score these notes with the notebook's `build()`; use the app's extractor, which marks denied findings as absent.
