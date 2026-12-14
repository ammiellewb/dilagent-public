# Opening brief review

| State | Desktop | Mobile |
|---|---|---|
| Confirmed Shah chart with development model | [Illustrative estimate](development-desktop.png) | [Illustrative estimate](development-mobile.png) |
| Confirmed Shah chart with approved export unavailable | [Demo mode](demo-desktop.png) | [Demo mode](demo-mobile.png) |

[Grounded answer](grounded-answer-mobile.png) · [STEMI passage applicability](stemi-passage.png) · [Correction before confirmation](proposed-withdrawal-mobile.png) · [Confirmed revision comparison](withdrawal-comparison.png)

Three desktop and mobile passes shaped the opening screen. The first moved chart findings into the space previously occupied by the large voice ribbon. In the second, the ECG row exposed the positive T-wave and Q-wave findings alongside ST status, and screenshots waited for transient confirmation notices to clear. The third placed collection timing beside the troponin values so the same timing remains visible in both model modes.

Run `python docs/ui-review/opening_brief.py` with the development preview on port 8128 and approved demo on 8130. Set `BRIEF_LIVE=1` to exercise the opening question, check that the answer cites the confirmed chart and a real passage, then check the STEMI scope answer. Browser profiles are disposable. The live scenario `stemi-scope` also checks citation integrity, the population qualification and that the chart revision stays unchanged.
