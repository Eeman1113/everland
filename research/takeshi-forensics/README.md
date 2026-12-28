# Takeshi forensics

Scripts that measure how human the resident's life looks, from his exported life log (`/lifelog` → Export full log).
They produced the baseline scorecard in `../PERSISTENT_LIFE_PLAN.md` (§1, Appendix A).

```bash
python3 parse.py takeshi-moriyama-life-log-since-genesis-*.txt   # → events.json, days.json (derived, not committed)
python3 a1_days.py; python3 a2_rep.py; python3 a3_social.py; python3 a4_goals.py; python3 a5_money_world.py; python3 a6_misc.py
```

- `a1_days.py`: rebuilds game days (wake, sleep, work, meals, trips, conversations).
- `a2_rep.py`: repetition in reflections, stories, speech and plans.
- `a3_social.py`: conversations per person over time, initiators, topics, promise follow-through.
- `a4_goals.py`: goals and arcs over time.
- `a5_money_world.py`: prices, wages, spending, weather and calendar awareness.
- `a6_misc.py`: moods, body, anomalies and invented names.

`events.json` and `days.json` are derived copies of his life and stay out of git; regenerate them from the log.
