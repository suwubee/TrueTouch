"""Original generative presets. Each is a kind of classical music with its own metre, tempo, rhythm, harmony and range.

A rhythm cell is one list of durations per bar, in quarter notes. basic = the idea that gets repeated; frag = what it breaks into;
contrast = the answer in a period; cad = the way to the final note. Harmonic plans are one roman numeral per bar, "a|b" for two in a bar.
"""

MAJ8_PERIOD = [['I', 'V', 'V', 'I', 'I', 'IV', 'V7', 'I'], ['I', 'IV', 'ii', 'V', 'I', 'IV', 'ii|V7', 'I'], ['I', 'vi', 'ii', 'V', 'I', 'vi', 'ii|V7', 'I']]
MAJ8_SENT = [['I', 'I', 'V', 'V', 'IV', 'ii', 'V7', 'I'], ['I', 'V', 'V', 'I', 'vi', 'ii', 'V7', 'I'], ['I', 'I', 'V7', 'V7', 'I', 'IV', 'V7', 'I']]
MAJ8_ROMAN = [['I', 'V', 'vi', 'iii', 'IV', 'I', 'ii|V7', 'I']]
MAJ8_MONTE = [['I', 'V7/IV', 'IV', 'V7/V', 'V', 'ii', 'V7', 'I']]
MAJ8_FONTE = [['I', 'V7/ii', 'ii', 'V7', 'I', 'IV', 'V7', 'I']]
MIN8_PERIOD = [['i', 'i', 'V', 'V', 'i', 'iv', 'V7', 'i'], ['i', 'iv', 'V7', 'i', 'i', 'iv', 'V7', 'i'], ['i', 'V7', 'V7', 'i', 'VI', 'iv', 'V7', 'i']]
MIN8_SENT = [['i', 'i', 'V7', 'V7', 'VI', 'iv', 'V7', 'i'], ['i', 'V7', 'V7', 'i', 'iv', 'ii°', 'V7', 'i'], ['i', 'i', 'iv', 'iv', 'VI', 'ii°', 'V7', 'i']]
MIN8_CIRCLE = [['i', 'iv', 'VII', 'III', 'VI', 'ii°', 'V7', 'i']]
MIN8_ANDAL = [['i', 'VII', 'VI', 'V', 'i', 'VII', 'VI|V7', 'i']]
MIN8_NEAP = [['i', 'iv', 'V7', 'i', 'VI', 'bII', 'V7', 'i']]
MIN8_RELATIVE = [['i', 'VII', 'III', 'III', 'VI', 'iv', 'V7', 'i'], ['i', 'III', 'VII', 'III', 'iv', 'VI', 'V7', 'i']]

def half(plan):
    """an 8-bar plan that ends on the dominant: the first half of a large period"""
    return plan[:6] + ['V', 'V']

def double(plans):
    """16 bars: the plan twice, the first time on a half close"""
    return [half(p) + p for p in plans]

GROUPS = [
    dict(id='G01', name='英雄进行曲', hint='大调，附点节奏，三和弦开头，铜管', mode='major', meter='4/4', bpm=112, root=62, bars=16, forms=['sentence', 'period'], acc='march', lead='hn', range=(12, 17),
         plans=double(MAJ8_SENT + MAJ8_MONTE), basic=[[[1.5, .5, 1, 1], [2, 2]], [[1.5, .5, 1.5, .5], [2, 1, 1]], [[1, .5, .5, 1, 1], [3, 1]], [[2, 1.5, .5], [3, 1]], [[1.5, .5, 1, 1], [3, 1]]],
         frag=[[1.5, .5, 1, 1], [1, .5, .5, 2], [.5, .5, 1, 1, 1]], contrast=[[[1, 1, 1, 1], [3, 1]], [[1.5, .5, 2], [2, 2]]], cad=[[[1, 1, 1, 1], [3, 1]], [[1.5, .5, 1.5, .5], [4]], [[2, 1, 1], [4]]], head=[3, 4, 2, 5], start=[0, 2, 4], leap=.3),
    dict(id='G02', name='悲壮葬礼进行曲', hint='小调，缓步，重复音和附点', mode='minor', meter='4/4', bpm=60, root=57, bars=8, forms=['sentence', 'period'], acc='march', lead='hn', range=(8, 13),
         plans=MIN8_PERIOD + MIN8_SENT + MIN8_NEAP, basic=[[[1, 1.5, .5, 1], [1, 1.5, .5, 1]], [[2, 1.5, .5], [2, 2]], [[1, 1.5, .5, 1], [3, 1]], [[1.5, .5, 2], [1.5, .5, 2]]], frag=[[1, 1.5, .5, 1], [1.5, .5, 2]],
         contrast=[[[2, 1, 1], [3, 1]], [[1.5, .5, 2], [3, 1]]], cad=[[[1.5, .5, 1, 1], [4]], [[2, 1.5, .5], [4]]], head=[0, 0, 1, 2, -1], start=[0, 2, 4], leap=.12, repeats=.35),
    dict(id='G03', name='圣咏赞歌', hint='大调，四声部，逐级进行，宽广', mode='major', meter='4/4', bpm=76, root=60, bars=16, forms=['period', 'aaba'], acc='hymn', lead='v1', range=(9, 14),
         plans=double(MAJ8_PERIOD + MAJ8_ROMAN), basic=[[[2, 1, 1], [2, 2]], [[1, 1, 1, 1], [2, 2]], [[1.5, .5, 1, 1], [2, 2]], [[2, 1, 1], [3, 1]]], frag=[[2, 1, 1], [1, 1, 2]], contrast=[[[1, 1, 1, 1], [3, 1]], [[2, 2], [2, 2]]],
         cad=[[[2, 1, 1], [4]], [[1, 1, 1, 1], [4]]], head=[1, 2, -1, 1, 3], start=[2, 4, 0], leap=.08),
    dict(id='G04', name='维也纳圆舞曲', hint='大调，长音接三拍的舞步', mode='major', meter='3/4', bpm=168, root=62, bars=16, forms=['period', 'sentence'], acc='waltz', lead='v1', range=(12, 17), unit=2,
         plans=double(MAJ8_PERIOD + MAJ8_FONTE), basic=[[[3], [1, 1, 1]], [[2, 1], [3]], [[1, 1, 1], [3]], [[3], [2, 1]], [[1.5, .5, 1], [3]]], frag=[[1, 1, 1], [2, 1]], contrast=[[[1, 1, 1], [2, 1]], [[3], [3]]], cad=[[[1, 1, 1], [3]], [[2, 1], [3]]], head=[2, 4, 3, 5], start=[0, 2, 4], leap=.3),
    dict(id='G05', name='忧郁圆舞曲', hint='小调，长音落下，带叹息', mode='minor', meter='3/4', bpm=132, root=57, bars=16, forms=['period', 'sentence'], acc='waltz', lead='ob', range=(10, 16),
         plans=double(MIN8_PERIOD + MIN8_RELATIVE), basic=[[[3], [1, 1, 1]], [[2, 1], [3]], [[1.5, .5, 1], [3]], [[3], [2, 1]]], frag=[[1, 1, 1], [1.5, .5, 1]], contrast=[[[1, 1, 1], [3]], [[2, 1], [2, 1]]], cad=[[[1, 1, 1], [3]], [[2, 1], [3]]], head=[-1, 2, 4, 3, -2], start=[4, 2, 7], leap=.25, sigh=.3),
    dict(id='G06', name='抒情慢板', hint='大调，长线条，倚音', mode='major', meter='4/4', bpm=72, root=60, bars=8, forms=['period', 'sentence'], acc='arp', lead='v1', range=(10, 16),
         plans=MAJ8_PERIOD + MAJ8_ROMAN + MAJ8_MONTE, basic=[[[1.5, .5, 2], [1, 1, 2]], [[3, 1], [1, 1, 2]], [[2, 1, 1], [3, 1]], [[1, 1, 2], [3, 1]]], frag=[[1, 1, 2], [1.5, .5, 2]], contrast=[[[1, 1, 1, 1], [3, 1]], [[3, 1], [3, 1]]], cad=[[[1.5, .5, 1, 1], [4]], [[2, 1, 1], [4]]], head=[2, 3, 1, 5, 4], start=[2, 4, 0], leap=.2, sigh=.35),
    dict(id='G07', name='悲歌', hint='小调，下行叹息，大提琴', mode='minor', meter='4/4', bpm=66, root=50, bars=8, forms=['period', 'sentence'], acc='hymn', lead='vc', range=(9, 15),
         plans=MIN8_PERIOD + MIN8_CIRCLE + MIN8_NEAP, basic=[[[3, 1], [2, 2]], [[1.5, .5, 1, 1], [3, 1]], [[2, 1, 1], [3, 1]], [[3, 1], [1, 1, 2]]], frag=[[1, 1, 2], [1.5, .5, 2]], contrast=[[[1, 1, 1, 1], [2, 2]], [[3, 1], [3, 1]]], cad=[[[2, 1, 1], [4]], [[1.5, .5, 1, 1], [4]]], head=[-1, 3, 2, 4, 1], start=[4, 2, 0], leap=.2, sigh=.45),
    dict(id='G08', name='夜曲', hint='钢琴独奏，左手分解和弦', mode='major', meter='4/4', bpm=66, root=60, bars=8, forms=['period'], acc='arp', lead='pf', range=(12, 17), piano=True,
         plans=MAJ8_PERIOD + MAJ8_ROMAN + MAJ8_FONTE, basic=[[[3, 1], [1.5, .5, 1, 1]], [[1.5, .5, 2], [1, .5, .5, 2]], [[2, 1, 1], [1.5, .5, 2]], [[3, .5, .5], [2, 2]]], frag=[[1, .5, .5, 2], [1.5, .5, 1, 1]], contrast=[[[1, .5, .5, 1, 1], [3, 1]], [[1.5, .5, 1, 1], [3, 1]]], cad=[[[1, .5, .5, 1, 1], [4]], [[1.5, .5, .5, .5, 1], [4]]], head=[2, 4, 5, 3, 1], start=[2, 4], leap=.3, sigh=.3),
    dict(id='G09', name='巴洛克协奏快板', hint='小调，十六分音符和模进', mode='minor', meter='4/4', bpm=108, root=57, bars=8, forms=['sequence'], acc='pulse', lead='v1', range=(12, 17),
         plans=MIN8_CIRCLE + MIN8_PERIOD, basic=[[[.5, .25, .25, .5, .5, 1, 1], [.5, .25, .25, .5, .5, 1, 1]], [[1, .5, .5, .5, .5, 1], [1, .5, .5, .5, .5, 1]], [[.25, .25, .25, .25, .5, .5, 1, 1], [.25, .25, .25, .25, .5, .5, 1, 1]]], frag=[[.5, .5, .5, .5, .5, .5, 1], [.25, .25, .25, .25, .5, .5, 1, 1]], contrast=[[[.5, .5, .5, .5, 1, 1], [.5, .5, .5, .5, 2]]], cad=[[[.5, .5, .5, .5, 1, 1], [4]], [[.25, .25, .25, .25, 1, 1, 1], [4]]], head=[2, 4, -2, 3, 1], start=[0, 4, 2], leap=.2, run=True),
    dict(id='G10', name='巴洛克咏叹', hint='大调，长音接细密的走句，行走低音', mode='major', meter='4/4', bpm=60, root=62, bars=8, forms=['period', 'sequence'], acc='walk', lead='v1', range=(10, 17),
         plans=MAJ8_FONTE + MAJ8_ROMAN + MAJ8_PERIOD, basic=[[[3, .5, .5], [.5, .5, .5, .5, 1, 1]], [[2.5, .5, .5, .5], [1, 1, 2]], [[3, .25, .25, .5], [1.5, .5, 2]]], frag=[[.5, .5, .5, .5, 1, 1], [1, .5, .5, 2]], contrast=[[[1, .5, .5, 1, 1], [3, 1]], [[.5, .5, .5, .5, 2], [3, 1]]], cad=[[[1, .5, .5, 1, 1], [4]], [[.5, .5, .5, .5, 1, 1], [4]]], head=[-1, 1, 2, 5, 4], start=[4, 7, 2], leap=.2, run=True, sigh=.25),
    dict(id='G11', name='古典快板', hint='大调，呼唤与回答，对称句法', mode='major', meter='4/4', bpm=132, root=60, bars=16, forms=['sentence', 'period'], acc='pulse', lead='v1', range=(12, 17),
         plans=double(MAJ8_SENT + MAJ8_PERIOD), basic=[[[1, 1, 1, 1], [.5, .5, .5, .5, 2]], [[2, 1, 1], [.5, .5, .5, .5, 1, 1]], [[1.5, .5, 1, 1], [1, 1, 2]], [[1, .5, .5, 1, 1], [2, 2]], [[2, 2], [.5, .5, .5, .5, 2]]], frag=[[.5, .5, .5, .5, 1, 1], [1, .5, .5, 2]], contrast=[[[.5, .5, .5, .5, 1, 1], [2, 2]]], cad=[[[.5, .5, .5, .5, 1, 1], [3, 1]], [[1, 1, 1, 1], [4]]], head=[2, 4, 3, 7, 1], start=[0, 2, 4], leap=.3),
    dict(id='G12', name='小步舞曲', hint='大调，三拍，优雅对称', mode='major', meter='3/4', bpm=112, root=62, bars=16, forms=['period', 'aaba'], acc='waltz', lead='ob', range=(10, 15),
         plans=double(MAJ8_PERIOD + MAJ8_FONTE), basic=[[[1, 1, 1], [2, 1]], [[1.5, .5, 1], [3]], [[1, .5, .5, 1], [2, 1]], [[2, 1], [1, 1, 1]], [[1, 1, 1], [3]]], frag=[[1, .5, .5, 1], [1, 1, 1]], contrast=[[[.5, .5, .5, .5, 1], [2, 1]], [[1, 1, 1], [1, 1, 1]]], cad=[[[1, 1, 1], [3]], [[1, .5, .5, 1], [3]]], head=[2, 1, 3, 4, -1], start=[0, 2, 4], leap=.2),
    dict(id='G13', name='田园', hint='大调，6/8，木管，近五声的旋律', mode='major', meter='6/8', bpm=100, root=60, bars=16, forms=['period', 'aaba'], acc='six', lead='ob', range=(9, 14),
         plans=double(MAJ8_PERIOD + MAJ8_SENT), basic=[[[1.5, 1, .5], [1.5, 1.5]], [[1, .5, 1, .5], [3]], [[1, .5, 1.5], [1, .5, 1.5]], [[.5, .5, .5, 1.5], [1, .5, 1.5]]], frag=[[1, .5, 1, .5], [1.5, 1, .5]], contrast=[[[1, .5, 1, .5], [1.5, 1.5]], [[1.5, 1.5], [1, .5, 1.5]]], cad=[[[1, .5, 1, .5], [3]], [[1.5, 1, .5], [3]]], head=[2, 1, 3, 4], start=[2, 0, 4], leap=.2, avoid=[3, 6]),
    dict(id='G14', name='塔兰泰拉', hint='小调，6/8，急速，炫技', mode='minor', meter='6/8', bpm=210, root=57, bars=16, forms=['sentence', 'sequence'], acc='six', lead='v1', range=(12, 17),
         plans=double(MIN8_PERIOD + MIN8_CIRCLE), basic=[[[1, .5, 1, .5], [1, .5, 1, .5]], [[.5, .5, .5, 1, .5], [1, .5, 1.5]], [[1, .5, .5, .5, .5], [1, .5, 1, .5]], [[.5, .5, .5, .5, .5, .5], [1, .5, 1.5]]], frag=[[.5, .5, .5, .5, .5, .5], [1, .5, 1, .5]], contrast=[[[.5, .5, .5, .5, .5, .5], [1, .5, 1.5]]], cad=[[[.5, .5, .5, .5, .5, .5], [3]], [[1, .5, 1, .5], [3]]], head=[2, 4, 1, 3], start=[0, 4, 2], leap=.25, run=True),
    dict(id='G15', name='小调切分舞曲', hint='和声小调，增二度，切分和急停', mode='harm', meter='2/4', bpm=104, root=57, bars=16, forms=['sentence', 'period'], acc='oom', lead='v1', range=(12, 17),
         plans=double(MIN8_PERIOD + MIN8_SENT), basic=[[[1, .5, .5], [.75, .25, 1]], [[.5, .5, .5, .5], [1, 1]], [[1.5, .5], [.5, .5, 1]], [[.75, .25, .5, .5], [1, 1]]], frag=[[.5, .5, .5, .5], [.75, .25, 1]], contrast=[[[.5, .5, .5, .5], [1.5, .5]], [[.25, .25, .25, .25, .5, .5], [1, 1]]], cad=[[[.5, .5, .5, .5], [2]], [[.75, .25, .5, .5], [2]]], head=[1, 2, 4, -1], start=[4, 0, 2], leap=.25, aug2=True),
    dict(id='G16', name='斯拉夫民歌风', hint='小调，窄音域，重复句，下属和声', mode='minor', meter='4/4', bpm=88, root=52, bars=16, forms=['aaba', 'period'], acc='hymn', lead='vc', range=(7, 12),
         plans=double(MIN8_RELATIVE + MIN8_PERIOD), basic=[[[1, 1, 1, 1], [2, 2]], [[1.5, .5, 1, 1], [2, 2]], [[1, 1, 2], [1, 1, 2]], [[2, 1, 1], [2, 2]]], frag=[[1, 1, 2], [1.5, .5, 2]], contrast=[[[1, 1, 1, 1], [3, 1]], [[1, 1, 2], [3, 1]]], cad=[[[1, 1, 1, 1], [4]], [[1.5, .5, 2], [4]]], head=[1, 2, 3, -1], start=[0, 2, 4], leap=.1),
    dict(id='G17', name='五声调式 · 东方歌谣', hint='五声音阶，没有半音，长笛', mode='major', scale='gong', meter='4/4', bpm=72, root=62, bars=8, forms=['period', 'aaba8'], acc='arp', lead='fl', range=(9, 14),
         plans=[['I', 'vi', 'ii', 'V', 'I', 'vi', 'ii|V', 'I'], ['I', 'I', 'vi', 'vi', 'ii', 'V', 'V', 'I'], ['vi', 'I', 'ii', 'V', 'I', 'vi', 'V', 'I']], basic=[[[1.5, .5, 1, 1], [2, 2]], [[1, .5, .5, 2], [1, 1, 2]], [[1.5, .5, 2], [1, 1, 2]], [[1, 1, 2], [3, 1]]], frag=[[1, .5, .5, 2], [1.5, .5, 2]], contrast=[[[1, .5, .5, 1, 1], [3, 1]]], cad=[[[1, .5, .5, 1, 1], [4]], [[1.5, .5, 1, 1], [4]]], head=[1, 2, 3, -1], start=[0, 2, 1], leap=.15),
    dict(id='G18', name='歌剧咏叹高潮', hint='大调，大跳上高音，长音撑住', mode='major', meter='4/4', bpm=69, root=60, bars=8, forms=['period', 'sentence'], acc='pulse', lead='v1', range=(14, 19),
         plans=MAJ8_MONTE + MAJ8_PERIOD + MAJ8_ROMAN, basic=[[[1, 1, 2], [3, 1]], [[1.5, .5, 2], [3, 1]], [[2, 1, 1], [3, 1]], [[1, 1, 1, 1], [3, 1]]], frag=[[1, 1, 2], [1.5, .5, 2]], contrast=[[[1, 1, 1, 1], [3, 1]], [[1.5, .5, 2], [2, 2]]], cad=[[[3, 1], [4]], [[2, 1, 1], [4]]], head=[5, 3, 4, 2], start=[2, 0, 4], leap=.3, sigh=.25),
    dict(id='G19', name='史诗号角', hint='四度五度的号角，圆号齐奏', mode='major', scale='mixo', meter='4/4', bpm=72, root=50, bars=8, forms=['sentence', 'period'], acc='trem', lead='hn', range=(12, 19),
         plans=[['I', 'I', 'bVII', 'I', 'IV', 'I', 'V', 'I'], ['I', 'bVII', 'IV', 'I', 'vi', 'IV', 'V', 'I'], ['I', 'I', 'IV', 'IV', 'bVII', 'IV', 'V', 'I']], basic=[[[2, 1, 1], [3, 1]], [[.75, .25, 3], [2, 2]], [[1.5, .5, 2], [3, 1]], [[3, 1], [3, 1]]], frag=[[2, 1, 1], [1.5, .5, 2]], contrast=[[[1, 1, 2], [3, 1]]], cad=[[[2, 1, 1], [4]], [[3, 1], [4]]], head=[3, 4, 7, 5], start=[0, 4], leap=.45),
    dict(id='G20', name='固定低音变奏', hint='小调，低音下行循环，旋律一层层上升', mode='minor', meter='3/4', bpm=76, root=57, bars=16, forms=['climb'], acc='hymn', lead='v1', range=(12, 19),
         plans=[['i', 'VII', 'VI', 'V'] * 3 + ['i', 'iv', 'V7', 'i'], ['i', 'v', 'VI', 'V7'] * 3 + ['i', 'VII', 'V7', 'i'], ['i', 'VII', 'iv', 'V'] * 3 + ['i', 'iv', 'V7', 'i']], basic=[[[1.5, .5, 1], [2, 1]], [[2, 1], [1, 1, 1]], [[1, 1, 1], [2, 1]], [[3], [1, 1, 1]]], frag=[[1, 1, 1], [.5, .5, 1, 1]], contrast=[[[1, 1, 1], [3]]], cad=[[[1, 1, 1], [3]]], head=[2, 1, 3, -1], start=[0, 2], leap=.2),
    dict(id='G21', name='谐谑曲', hint='小调，三拍极快，跳弓和突然的强弱', mode='minor', meter='3/4', bpm=176, root=60, bars=16, forms=['sentence', 'period'], acc='waltz', lead='fl', range=(12, 17),
         plans=double(MIN8_PERIOD + MIN8_SENT), basic=[[[.5, .5, 1, 1], [1, 1, 1]], [[1, 1, 1], [.5, .5, 2]], [[.5, .5, .5, .5, 1], [2, 1]], [[1, 1, 1], [3]]], frag=[[.5, .5, 1, 1], [1, 1, 1]], contrast=[[[.5, .5, .5, .5, .5, .5], [1, 1, 1]]], cad=[[[.5, .5, .5, .5, 1], [3]], [[1, 1, 1], [3]]], head=[2, 4, -1, 3], start=[0, 4, 2], leap=.3),
    dict(id='G22', name='赋格主题', hint='小调，长音加大跳，然后奔跑', mode='minor', meter='4/4', bpm=84, root=57, bars=8, forms=['fugue'], acc='walk', lead='v1', range=(12, 17),
         plans=MIN8_CIRCLE + MIN8_PERIOD, basic=[[[2, 1, 1], [.5, .5, .5, .5, 1, 1]], [[1, 1, 1, 1], [.5, .5, .5, .5, 2]], [[1.5, .5, 1, 1], [.5, .5, .5, .5, 1, 1]]], frag=[[.5, .5, .5, .5, 1, 1], [.25, .25, .25, .25, .5, .5, 1, 1]], contrast=[[[.5, .5, .5, .5, 1, 1], [.5, .5, .5, .5, 2]]], cad=[[[.5, .5, .5, .5, 1, 1], [4]]], head=[4, 3, 5, -3], start=[0, 4], leap=.25, run=True),
    dict(id='G23', name='凯旋盛典', hint='大调，宽广的步子，先低后高', mode='major', meter='4/4', bpm=92, root=55, bars=16, forms=['period', 'aaba'], acc='march', lead='hn', range=(10, 16),
         plans=double(MAJ8_PERIOD + MAJ8_MONTE), basic=[[[2, 1, 1], [2, 2]], [[3, 1], [2, 2]], [[2, 2], [1, 1, 2]], [[1.5, .5, 2], [2, 2]]], frag=[[2, 1, 1], [1, 1, 2]], contrast=[[[1, 1, 1, 1], [2, 2]], [[2, 1, 1], [3, 1]]], cad=[[[2, 1, 1], [4]], [[2, 2], [4]]], head=[1, 2, -1, 3], start=[2, 0, 4], leap=.15),
    dict(id='G24', name='西班牙哈巴涅拉', hint='弗里几亚色彩，下行半音，切分低音', mode='minor', scale='minor', meter='2/4', bpm=76, root=50, bars=16, forms=['period', 'sentence'], acc='habanera', lead='vc', range=(9, 14),
         plans=double(MIN8_ANDAL + [['i', 'i', 'bII', 'bII', 'i', 'iv', 'bII', 'i']]), basic=[[[.5, .5, .5, .5], [1.5, .5]], [[.75, .25, 1], [.75, .25, 1]], [[1, .5, .5], [2]], [[.25, .25, .5, 1], [1.5, .5]]], frag=[[.75, .25, 1], [.5, .5, 1]], contrast=[[[.5, .5, .5, .5], [2]]], cad=[[[.5, .5, .5, .5], [2]], [[.75, .25, 1], [2]]], head=[-1, -1, -2, 2], start=[4, 2, 3], leap=.12),
    dict(id='G26', name='船歌', hint='小调，6/8，水面般摇动，单簧管', mode='minor', meter='6/8', bpm=96, root=52, bars=16, forms=['period', 'aaba'], acc='six', lead='cl', range=(9, 15),
         plans=double(MIN8_PERIOD + MIN8_RELATIVE), basic=[[[1.5, 1, .5], [1, .5, 1.5]], [[1, .5, 1, .5], [1.5, 1.5]], [[3], [1, .5, 1.5]], [[1.5, 1, .5], [3]]], frag=[[1, .5, 1, .5], [1.5, 1, .5]], contrast=[[[1, .5, 1, .5], [3]]], cad=[[[1, .5, 1, .5], [3]], [[1.5, 1, .5], [3]]], head=[1, 2, -1, 3], start=[4, 2, 0], leap=.15, sigh=.3),
]
