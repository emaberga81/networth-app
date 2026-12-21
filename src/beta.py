"""Beta build: index.src.html + the Fjord ledger theme -> docs/beta/index.html.
Same code and functions as the main app; only looks change. Each patch must match exactly once."""
import os, re
here = os.path.dirname(os.path.abspath(__file__))

def patch(s):
    def rep(a, b):
        nonlocal s
        n = s.count(a)
        assert n == 1, f'beta patch matched {n} times: {a[:70]!r}'
        s = s.replace(a, b)
    theme = open(os.path.join(here, 'theme-fjord.css'), encoding='utf-8').read()
    rep('family=Figtree:wght@400;500;600;800', 'family=Schibsted+Grotesk:wght@400;500;600;700;800')
    rep('<title>Net Worth</title>', '<title>Net Worth (beta)</title>')
    rep('</style>', theme + '\n</style>')
    rep(' <span id="eyeSlot"></span>', ' <span class="betachip">Beta</span>\n <span id="eyeSlot"></span>')
    # Overview and Investments: value + chart become one spruce panel, the figures below go in a white sheet
    for top, rng in (('<div class="seg" role="group" aria-label="Currency" id="curSeg"', 'rangeSeg'),
                     ('<div class="seg" role="group" aria-label="Which investments" id="pViewSeg"', 'pRangeSeg')):
        i = s.index(top); a = s.rindex('<div class="wrap hcard">', 0, i)
        s = s[:a] + '<div class="wrap hcard xh xa">' + s[a + len('<div class="wrap hcard">'):]
        j = s.index(f'id="{rng}"'); b = s.rindex('<div class="wrap hcard">', 0, j)
        s = s[:b] + '<div class="wrap hcard xh xb">' + s[b + len('<div class="wrap hcard">'):]
        k = s.index(' <div class="hs">', j)
        s = s[:k] + '</div>\n<div class="wrap hcard">\n' + s[k:]
    # Overview like the mockup: label + currency in one row, chart full-bleed with the range under it, figures as tiles
    rep('<section id="overview" class="band"><div class="wrap"><h1 id="heroTitle" class="pt">Net worth</h1></div>',
        '<section id="overview" class="band"><h1 class="vh">Overview</h1>')
    rep('  <div class="seg" role="group" aria-label="Currency" id="curSeg" style="margin:0 0 6px"></div>',
        '  <div class="xrow"><span id="heroTitle" class="xlbl">Net worth</span><div class="seg xs" role="group" aria-label="Currency" id="curSeg"></div></div>')
    for rng, fig in (('rangeSeg', 'nwFig'), ('pRangeSeg', 'pFig')):
        m = re.search(r'  <div class="seg" role="group" aria-label="[^"]*" id="%s"></div>\n' % rng, s); seg = m.group(0)
        s = s.replace(seg, '', 1)
        f = s.index('id="%s"' % fig); e = s.index('</div></div>\n', f) + len('</div></div>\n')
        s = s[:e] + seg.replace('class="seg"', 'class="seg xr"') + s[e:]
    rep('<div class="wrap hcard">\n <div class="hs">\n  <div class="kpis" id="rangeKpis"', '<div class="wrap hcard xtiles">\n <div class="hs">\n  <div class="kpis" id="rangeKpis"')
    rep('<section id="investments" class="band">\n<div class="wrap"><h1 class="pt">Investments</h1></div>', '<section id="investments" class="band"><h1 class="vh">Investments</h1>')
    rep('for(const i of show)h+=`<text x="${x(i)}" y="${H-8}" text-anchor="${i===n-1&&x(i)>W-30?\'end\':\'middle\'}"',
        'for(const i of show)h+=`<text x="${XH&&i===show[0]?14:XH&&i===n-1?W-14:x(i)}" y="${H-8}" text-anchor="${XH&&i===show[0]?\'start\':i===n-1&&x(i)>W-30?\'end\':\'middle\'}"')
    rep('  <div class="seg" role="group" aria-label="Which investments" id="pViewSeg" style="margin:0 0 6px"></div>',
        '  <div class="xrow"><span class="xlbl">Investments</span><div class="seg xs" role="group" aria-label="Which investments" id="pViewSeg"></div></div>')
    rep('r="5" fill="${c}" stroke="${css(\'--bg\')}"', 'r="5" fill="${XH&&si===0?css(\'--c2\'):c}" stroke="${css(\'--bg\')}"')
    # charts in a spruce panel: no y axis or grid, edge to edge
    rep('  const L=narrow?56:64,Rr=12,T=12,B=28,', '  const XH=!!fig.closest(\'.xh\'),L=XH?0:(narrow?56:64),Rr=XH?9:12,T=12,B=XH?24:28,')
    rep('  for(const t of tk)h+=`<line x1="${L}" x2="${W-Rr}"', '  if(!XH)for(const t of tk)h+=`<line x1="${L}" x2="${W-Rr}"')
    rep('<div class="hcard"><div class="big" id="holdTitle">', '<div class="hcard xh"><div class="big" id="holdTitle">')
    rep('<div class="hcard"><div class="kpis" id="budKpis"', '<div class="hcard xh"><div class="kpis" id="budKpis"')
    rep('<div class="hcard"><div class="metro" id="metro">', '<div class="hcard xh"><div class="metro" id="metro">')
    # charts read colours from where they are drawn, so they follow the panel they sit in
    rep("function lineChart(id,cfg){\n const fig=document.getElementById(id),s=fig.querySelector('svg'),tip=fig.querySelector('.tip');",
        "function lineChart(id,cfg){\n const fig=document.getElementById(id),s=fig.querySelector('svg'),tip=fig.querySelector('.tip');\n const css=v=>getComputedStyle(fig).getPropertyValue(v).trim();")
    # the ridge: fill under the first line inside a spruce panel
    a = '   h+=`<path d="${d}" fill="none" stroke="${c}"'
    rep(a, '   if(si===0&&first>=0&&fig.closest(\'.xh\'))h+=`<path d="${d} L${x(last)} ${H-B} L${x(first)} ${H-B} Z" fill="${css(\'--area\')}" stroke="none"/>`;\n' + a)
    return s

if __name__ == '__main__':
    print(len(patch(open(os.path.join(here, 'index.src.html'), encoding='utf-8').read())))
