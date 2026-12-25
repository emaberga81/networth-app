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
    # time-range buttons under the chart (Overview, Investments)
    for seg, fig in (('  <div class="seg" role="group" aria-label="Time range" id="rangeSeg"></div>\n', '<div class="fig" id="nwFig"><svg role="img" aria-label="Net worth by month"></svg><div class="tip"></div></div>\n'),
                     ('  <div class="seg" role="group" aria-label="Portfolio time range" id="pRangeSeg"></div>\n', '<div class="fig" id="pFig"><svg role="img" aria-label="Portfolio value and money paid in"></svg><div class="tip"></div></div>\n')):
        rep(seg, '')
        rep(fig, fig + seg.replace('class="seg"', 'class="seg segbelow"'))
    rep('<a href="beta/" id="betaLink" style="--l:var(--ink2)"><i></i><span>Try the beta<small>The new look, same data</small>',
        '<a href="../" id="betaLink" style="--l:var(--ink2)"><i></i><span>Back to normal<small>Leave the beta</small>')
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
