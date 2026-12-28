import json,collections,re,statistics as st
ev=json.load(open('events.json'));C=collections.Counter
for i,e in enumerate(ev): e['i']=i
g0=ev[0]['abs']
snapi=[(i,int(re.search(r'wallet ¥(\d+)',e['text'])[1])) for i,e in enumerate(ev) if e['k']=='server' and 'wallet' in e['text']]
for (a,wa),(b,wb) in zip(snapi,snapi[1:]):
    seg=ev[a:b]; er=sum(e['amt'] for e in seg if e['k']=='earn'); py=sum(e['amt'] for e in seg if e['k'] in('pay','tram'))
    gd=(ev[b]['abs']-ev[a]['abs'])/1440
    print(ev[a]['real'],'->',ev[b]['real'],'game days %.1f'%gd,'logged net',er-py,'actual Δ',wb-wa,'unexplained',wb-wa-(er-py),'per game day %.0f'%((wb-wa-(er-py))/gd if gd else 0))
EVW=r'(festival|accident|ambulance|police|arrest|fire\b|crash|siren|closed|new shop|opened|election|news|earthquake|typhoon)'
xs=[(e['real'],e['k'],(e.get('body') or e['text'])[:150]) for e in ev if e['k'] in('reflect','story','speech') and re.search(EVW,(e.get('body') or ''),re.I)]
print('world-event words',len(xs),C(m.lower() for e in ev if e['k'] in('reflect','story','speech') for m in re.findall(EVW,(e.get('body') or ''),re.I)).most_common(12))
for x in xs[:10]: print('  ',x)
# age 58 
a58=[e for e in ev if e['k'] in('story','reflect') and re.search(r'\b58\b',e.get('body',''))]
print('stories saying 58',len(a58),'game day range',(a58[0]['abs']-g0)//1440,(a58[-1]['abs']-g0)//1440,'total game days',(ev[-1]['abs']-g0)//1440)
# 'this week' claims
wk=[(e['real'],re.search(r'[^.]*this week[^.]*',e['body'],re.I)[0][:160]) for e in ev if e['k']=='story' and re.search('this week',e['body'],re.I)]
print('this week claims',len(wk),wk[:2])
# hallucinated names in story/reflect: capitalized words
t=json.load(open(__import__('os').path.join(__import__('os').path.dirname(__file__), '..', '..', 'server', 'town.json')))
first=set(p['name'].split()[0] for p in t['npcs']); full=set(p['name'] for p in t['npcs'])
placewords=set(w for p in t['places'] for w in re.findall(r'[A-Z][a-z\-]+',p.get('name') or ''))
conv=set(e['person'] for e in ev if e['k']=='tstart')
caps=C()
for e in ev:
    if e['k'] in('story','reflect'):
        for w in re.findall(r'(?<![.!?]\s)(?<!^)\b([A-Z][a-z]{2,})\b',e['body']): caps[w]+=1
common=set('The This That Today Back Lying Everland Nagoya Murakami Miles Davis Coltrane Kawa Norwegian Wood Lena Omar Takumi Tomas Maya Ren After But And His Her Yet Still Then When Now One Just Takeshi Even'.split())
print('capitalized tokens not NPC first names / place words',[(w,c) for w,c in caps.most_common(80) if w not in first and w not in placewords and w not in common][:30])
print('Hana mentions as person',sum(1 for e in ev if e['k'] in('story','reflect','speech') and re.search(r"\bHana(?! Florist)(’s|'s)?\b",e.get('body',''))), [ (e.get('body') or '')[:120] for e in ev if e['k'] in('story','reflect') and re.search(r"Hana(?! Florist)",e.get('body',''))][:3])
print('Hana in npc?', 'Hana' in first)
# referenced people names in speech that aren't the interlocutor or any NPC
# Lena fade
L=[e for e in ev if e['k']=='tstart' and e['person']=='Lena Watanabe']; print('Lena last convs',[e['real'] for e in L[-4:]])
# Shifts: work decisions on weekend? Wed/Sun off already. Check 'visit' blocks: what decision happens at visit time
plans=[e for e in ev if e['k']=='plan']
vis=C()
dec=[e for e in ev if e['k']=='decide']
for p in plans:
    pass
vd=[e for e in dec if re.search(r'\bvisit',(e.get('intent') or '')+(e.get('reason') or ''),re.I)]
print('decisions w/ visit intent',len(vd),C(e['act'] for e in vd).most_common(),[e['text'][:120] for e in vd[:4]])
# visit someone's home? any decision with "'s home|house|apartment"
print('visit someone home',[e['text'][:150] for e in dec if re.search(r"(\w+)'s (home|house|place|apartment)",e['text'])][:5])
# hunger after eating
last_eat=None; hung_after=0; hung=0
for e in dec:
    if e['act']=='eat': last_eat=e['abs']
    r=(e.get('reason') or '')
    if re.search(r'hungry|starv|famish|stomach|growl',r,re.I):
        hung+=1
        if last_eat is not None and e['abs']-last_eat<=90: hung_after+=1
print('hunger reasons',hung,'within 90 game-min of an eat decision',hung_after)
# hunger reasons resulting in non-eat action
hn=[e for e in dec if re.search(r'hungry|starv|famish|stomach|growl',(e.get('reason') or ''),re.I)]
print('hungry -> action',C(e['act'] for e in hn).most_common())
# illness/fatigue
ill=[e for e in ev if e['k'] in('reflect','story','plan','decide') and re.search(r'\b(sick|fever|cold\b|flu|cough|doctor|hospital|medicine|injur|headache)',(e.get('body') or e['text']),re.I)]
print('illness words',len(ill),[ (e.get('body') or e['text'])[:120] for e in ill[:5]])
fat=[e for e in ev if e['k'] in('reflect','story','plan','decide','speech') and re.search(r'tired|exhaust|fatigue|legs ache|back ache|sore|weary|drained',(e.get('body') or e.get('reason') or e.get('quote') or ''),re.I)]
print('fatigue mentions',len(fat))
# missed work days / sick days: workdays (Mon,Tue,Thu,Fri,Sat) without earn
# naps
print('nap decisions',sum(1 for e in dec if 'nap' in (e.get('intent') or '')))
# Habit fallback / quota
print('habit fallbacks',sum(1 for e in ev if 'habit' in e['text']),C(re.sub(r'".*"','"X"',e['text'])[:60] for e in ev if e['k']=='other').most_common(5))
print('falls asleep without reflection',sum(1 for e in ev if 'falls asleep without much thought' in e['text']))
# Murakami closure repeated
nw=[e['real'] for e in ev if e['k']=='reflect' and re.search(r'(finally )?(closed|finished) (Murakami|Norwegian)',e['body'])]; print('"finished/closed Norwegian Wood" reflections',len(nw),nw[:5])
rd=[e for e in ev if re.search(r'murakami',e['text'],re.I) and e['k']=='decide' and e['abs']>ev[[x['real'] for x in ev].index(nw[0]) if nw else 0]['abs']] if nw else []
print('Murakami reading decisions after finishing',len(rd))
