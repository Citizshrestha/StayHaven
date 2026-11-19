# Material Symbols icon font

The app ships its own copy of Google's Material Symbols (Outlined) font,
trimmed to the icons it uses, instead of loading it from Google Fonts. When
Google Fonts is slow or blocked, icons used to show as words ("dashboard",
"group", "payments").

- Font: `src/shared/styles/fonts/material-symbols-outlined.woff2` (about 24 KB)
- CSS: `src/shared/styles/material-symbols.css`
- `included.json`: the icon names in the font
- `all-names.txt`: the published Material Symbols icon names, used by the test to spot icon names in code (the build finds icons by shaping words with the full font, so aliases such as `auto_awesome` are included too)

`npm test` fails if the code uses an icon name that is not in the font.

## After using a new icon

```
npm install --no-save material-symbols@0.49.0
pip install fonttools brotli uharfbuzz
python scripts/material-symbols/build.py
```

The font is licensed under Apache 2.0 (Google).
