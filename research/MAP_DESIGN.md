# everland — Pixel Map Design Notes

Research: cozy pixel-art town/map practice ([80.lv on Dorfromantik's minimalist cozy design](https://80.lv/articles/how-dorfromantik-expands-its-cozy-world-through-minimalist-design),
[Slynyrd Pixelblog](https://www.slynyrd.com/blog/2021/11/30/pixelblog-35-top-down-interiors),
[budgetpixel cozy scene steps](https://budgetpixel.com/blog/how-to-create-a-cozy-pixel-art-scene-in-5-steps)) plus the codixel skill rules.
Everything below is an original style for everland; no game's art is copied.

Principles applied
- **Readability first** — districts read at 1 px = 1 m: roads dark cool grey, paths warm light, roofs mid-value so
  buildings pop; water is the most saturated element.
- **Tight, hue-shifted ramps** — every material has 4–5 tones; shadows shift toward blue/violet, highlights toward
  warm yellow, saturation drops at both ends (codixel §3).
- **One light, top-left** — roofs get a lit top/left edge and a shaded bottom/right edge (selective outline), plus a
  2 px soft drop shadow toward bottom-right.
- **No salt-and-pepper grain** — grass and fields use smooth fbm noise + ordered (Bayer) dither, not random speckle.
- **Cozy accents** — sakura pink, lantern vermilion and torii red are the only hot colours; used sparingly.
- **Living layer, seamless** — water shimmer and cloud shadows use looping noise; vehicles follow their real routes;
  every citizen is a 1 px figure in their own colour; chimneys puff; at night the map dims to indigo and street
  lamps/windows glow warm.
- **Measured motion** — water drifts ~0.5 px/s, clouds ~1.5 px/s, trains at their true speed (14 m/s → 14 px/s).
