import json,collections,re,statistics as st
ev=json.load(open('events.json'));C=collections.Counter
for i,e in enumerate(ev): e['i']=i
ME='Takeshi Moriyama'
convs=[]
for i,e in enumerate(ev):
    if e['k']=='tstart':
        j=i+1; lines=[]
        while j<len(ev) and not (ev[j]['k']=='tpart' and ev[j]['person']==e['person']) and j<i+60:
            if ev[j]['k']=='speech': lines.append(ev[j])
            j+=1
        end=ev[j] if j<len(ev) else ev[-1]
        convs.append(dict(i=i,abs=e['abs'],real=e['real'],p=e['person'],lines=lines,dur=end['abs']-e['abs'],reason=end.get('reason')))
print('conversations',len(convs))
print('people',C(c['p'] for c in convs).most_common())
# initiator: first speech speaker
print('first speaker',C('TM' if c['lines'] and c['lines'][0]['spk']==ME else ('npc' if c['lines'] else 'none') for c in convs))
print('lines per conv',C(len(c['lines']) for c in convs).most_common())
print('dur game min',sorted(C(c['dur']//5*5 for c in convs).items())[:15])
print('part reasons',C(c['reason'] for c in convs).most_common(10))
# per person by real day
days=sorted(set(c['real'][:10] for c in convs))
P=[p for p,_ in C(c['p'] for c in convs).most_common(12)]
print('realday '+' '.join(p.split()[0][:5]+p.split()[1][:1] for p in P))
for d in days:
    cc=C(c['p'] for c in convs if c['real'][:10]==d); print(d,' '.join('%6d'%cc[p] for p in P))
# where conversations happen: last arrival before
place=None;where=C()
ci=0;cs=set(c['i'] for c in convs)
for e in ev:
    if e['k']=='arrive': place=e['place']
    if e['k']=='decide' and e['act'] in('home','sleep'): pass
    if e['i'] in cs: where[place]+=1
print('conv location (last arrival)',where.most_common(8))
# distinct people ever met
everyone=set(c['p'] for c in convs); print('distinct interlocutors',len(everyone))
# First and last appearance by game day
for p in everyone:
    xs=[c['abs'] for c in convs if c['p']==p]
    print('  %-18s n=%4d first gameday %4d last %4d'%(p,len(xs),(min(xs)-ev[0]['abs'])//1440,(max(xs)-ev[0]['abs'])//1440))
# Topics
TOP={'rain/weather':r'rain|drizzle|storm|sun|cloud|wind|weather|sky','broth/ramen/work':r'broth|ramen|miso|counter|shift|rush|order|bowl|noodle','coffee/tea':r'coffee|tea|brew|kissa','food other':r'takoyaki|fish|mackerel|iwashi|bread|bento|onigiri|sake|izakaya|yakisoba|dumpling','scooter/money':r'scooter|¥|yen|sav|money|cash|budget','books/murakami':r'murakami|book|page|read|novel','music/jazz':r'jazz|vinyl|sax|miles|coltrane','family/past':r'daughter|son|wife|family|nagoya|father|mother|kid','feelings/health':r'tired|sick|ache|lonely|sad|worried|happy|stress|back hurts|knee','news/town events':r'festival|news|heard|election|new shop|opened|closed|fire|accident|police|ambulance|tram broke|arrest','the future/plans':r'tomorrow|next week|weekend|friday|saturday|sunday|monday|tonight|later'}
tc=C(); 
for c in convs:
    txt=' '.join(l['body'] for l in c['lines']).lower()
    for k,r in TOP.items():
        if re.search(r,txt): tc[k]+=1
print('topic share of conversations',[(k,v,f'{v/len(convs):.0%}') for k,v in tc.most_common()])
# NPC self-disclosure: NPC lines with I/my about their own lives non-work
npc=[l for c in convs for l in c['lines'] if l['spk']!=ME]
selfd=[l['body'] for l in npc if re.search(r"\b(my (daughter|son|wife|husband|mom|dad|family|kid|sister|brother)|i moved|i quit|new job|i'm leaving|got married|my birthday|i'm sick|vacation|holiday)\b",l['body'].lower())]
print('NPC self-disclosure lines',len(selfd),selfd[:8])
# promises / plans in conversation
PR=re.compile(r"\b(let's|lets|i'll|we'll|see you|tomorrow|tonight|after (we close|the shift|work|close)|next (week|time)|on (monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this (weekend|friday|saturday|sunday))\b",re.I)
prom=[(c,l) for c in convs for l in c['lines'] if PR.search(l['body'])]
print('lines with plan/promise language',len(prom),'in',len(set(id(c) for c,l in prom)),'convs')
# specific: activity nouns in promises and check follow-up within 24 game h: decision with matching act/place, or conversation with same person
ACT={'coffee':('cafe',None),'tea':('cafe',None),'takoyaki':(None,'takoyaki'),'river':('river',None),'shrine':('shrine',None),'bench':('bench',None),'beach':('other','beach'),'izakaya':('eat','Izakaya'),'sake':('eat','Izakaya'),'bowl':('eat','Ramen'),'walk':('walk',None),'fish':('shop','Sakana'),'flowers':('shop','Hana'),'bouquet':('shop','Hana')}
dec=[e for e in ev if e['k']=='decide']
res=C();ex=[]
for c,l in prom:
    b=l['body'].lower()
    for w,(act,plc) in ACT.items():
        if re.search(r'\b'+w,b):
            win=[d for d in dec if c['abs']<d['abs']<=c['abs']+24*60]
            hit_act=any((act is None or d['act']==act) and (plc is None or plc.lower() in (d['text'].lower())) for d in win)
            withp=any(cc['p']==c['p'] and c['abs']<cc['abs']<=c['abs']+24*60 for cc in convs)
            # joint: decision whose text mentions person first name
            fn=c['p'].split()[0]
            joint=any(fn in d['text'] for d in win)
            res[(w,hit_act,withp,joint)]+=1
            if len(ex)<6 and not hit_act: ex.append((c['p'],l['body'][:90]))
            break
agg=C()
for (w,a,p,j),v in res.items():
    agg[(w,'total')]+=v; agg[(w,'act_in_24h')]+=v*a; agg[(w,'met_again_24h')]+=v*p; agg[(w,'decision_mentions_person')]+=v*j
for w in ACT:
    if agg[(w,'total')]: print('  promise',w,{k:agg[(w,k)] for k in ['total','act_in_24h','met_again_24h','decision_mentions_person']})
print(' examples not followed',ex)
# takoyaki
tk=[e for e in ev if 'takoyaki' in e['text'].lower()]
print('takoyaki mentions',len(tk),'by kind',C(e['k'] for e in tk),'decisions/arrivals at takoyaki',[e['text'][:120] for e in tk if e['k'] in('decide','arrive','pay')][:5])
print('first/last takoyaki',tk[0]['real'],tk[0]['text'][:200],'\n',tk[-1]['real'],tk[-1]['text'][:200])
# decisions mentioning someone (joint activity / visit)
names=[p.split()[0] for p in everyone]
jd=[d for d in dec if any(re.search(r'\b'+n+r'\b',d['text']) for n in names)]
print('decisions mentioning a person',len(jd),'of',len(dec)); print([d['text'][:140] for d in jd[:5]])
visit=[d for d in dec if 'visit' in d['text'].lower()]
print('"visit" decisions',len(visit),C(d['act'] for d in visit).most_common(5))
pv=sum(1 for e in ev if e['k']=='plan' for b in e['blocks'] if 'visit' in b); print('visit blocks in plans',pv)
