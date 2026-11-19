"""Rebuild src/shared/styles/fonts/material-symbols-outlined.woff2 with only the
icons the app uses. See README.md. Needs: pip install fonttools brotli uharfbuzz.

Some icon names are built in steps inside the font (e.g. "auto" first, then
"auto_awesome"), so every ligature step an icon passes through is kept, and the
result is checked by shaping every name with HarfBuzz: each must still become
exactly one icon glyph."""
import glob, json, os, re, sys
import uharfbuzz as hb
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

HERE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.abspath(os.path.join(HERE, '..', '..'))
SOURCE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(FRONTEND, 'node_modules', 'material-symbols', 'material-symbols-outlined.woff2')
OUT = os.path.join(FRONTEND, 'src', 'shared', 'styles', 'fonts', 'material-symbols-outlined.woff2')


def candidate_words():
    """Every word in a file that uses the icon font (static names or icon maps),
    plus every superadmin file."""
    words = set()
    for path in glob.glob(os.path.join(FRONTEND, 'src', '**', '*.js*'), recursive=True):
        text = open(path, encoding='utf-8', errors='ignore').read()
        if 'material-symbols' in text or f'{os.sep}superadmin{os.sep}' in path:
            words |= set(re.findall(r'[a-z0-9_]{2,}', text))
    return words

def shape(path, name):
    blob = hb.Blob.from_file_path(path)
    font = hb.Font(hb.Face(blob))
    buf = hb.Buffer()
    buf.add_str(name)
    buf.guess_segment_properties()
    hb.shape(font, buf, {'liga': True})
    return [g.codepoint for g in buf.glyph_infos]

def to_ttf(source, dest):
    f = TTFont(source, lazy=False)
    f.flavor = None
    f.save(dest)

def main():
    full_ttf = OUT + '.full.ttf'
    to_ttf(SOURCE, full_ttf)
    font = TTFont(full_ttf, lazy=False)
    order = font.getGlyphOrder()
    cmap = font.getBestCmap()
    char_glyphs = {cmap[ord(c)] for c in 'abcdefghijklmnopqrstuvwxyz0123456789_' if ord(c) in cmap}  # plain letters/digits

    # 1. Which words are icons: the font turns them into one icon glyph. This
    #    also finds names the published list leaves out (e.g. "auto_awesome").
    final = {}
    for word in sorted(candidate_words()):
        gids = shape(full_ttf, word)
        if len(gids) == 1 and order[gids[0]] not in char_glyphs:
            final[word] = order[gids[0]]
    used = sorted(final)

    # 2. Keep the ligatures that produce those glyphs, and (repeatedly) the ones
    #    producing the in-between glyphs they are built from.
    tables = []
    for lookup in font['GSUB'].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            table = sub.ExtSubTable if lookup.LookupType == 7 else sub
            if hasattr(table, 'ligatures'):
                tables.append(table)
    keep = set(final.values())
    changed = True
    while changed:
        changed = False
        for table in tables:
            for first, ligs in table.ligatures.items():
                for lig in ligs:
                    if lig.LigGlyph in keep:
                        for g in [first, *lig.Component]:
                            if g not in keep:
                                keep.add(g)
                                changed = True
    for table in tables:
        for first in list(table.ligatures):
            kept = [l for l in table.ligatures[first] if l.LigGlyph in keep]
            if kept:
                table.ligatures[first] = kept
            else:
                del table.ligatures[first]

    opts = subset.Options()
    opts.layout_features = ['*']
    opts.hinting = False
    opts.notdef_outline = True
    opts.name_IDs = ['*']
    sub = subset.Subsetter(opts)
    sub.populate(text=''.join(sorted(set(''.join(used)))), glyphs=sorted(keep))
    sub.subset(font)
    tmp = OUT + '.tmp.ttf'
    font.save(tmp)
    # Fixed weight 400, grade 0, size 24; FILL stays (filled and outlined icons are both used).
    font = instancer.instantiateVariableFont(TTFont(tmp), {'wght': 400, 'GRAD': 0, 'opsz': 24})
    font.save(tmp)

    # 3. Check: every name still becomes its one icon glyph. Trimming renames
    #    glyphs, so compare through each icon's code point (e.g. U+E850).
    code_of = {g: cp for cp, g in TTFont(full_ttf, lazy=False).getBestCmap().items()}
    small = TTFont(tmp)
    small_order, small_cmap = small.getGlyphOrder(), small.getBestCmap()
    letters = {small_cmap[ord(c)] for c in set(''.join(used)) if ord(c) in small_cmap}
    bad = []
    for name in used:
        gids = shape(tmp, name)
        got = small_order[gids[0]] if len(gids) == 1 else None
        expected = small_cmap.get(code_of.get(final[name], -1))
        if got is None or got in letters or (expected is not None and got != expected):
            bad.append(name)
    if bad:
        raise SystemExit(f'Icons broken by trimming: {bad}')

    font.flavor = 'woff2'
    font.save(OUT)
    for p in (tmp, full_ttf):
        os.remove(p)
    json.dump(used, open(os.path.join(HERE, 'included.json'), 'w'), indent=0)
    print(f'{len(used)} icons, all checked, {os.path.getsize(OUT)} bytes -> {OUT}')

if __name__ == '__main__':
    main()
