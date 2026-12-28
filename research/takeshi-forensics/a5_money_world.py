import json,collections,re,statistics as st
ev=json.load(open('events.json'));C=collections.Counter
for i,e in enumerate(ev): e['i']=i
g0=ev[0]['abs']; B=lambda e:(e['abs']-g0)//1440//100; nb=15
def q(xs):
    xs=sorted(xs); n=len(xs)
    return dict(n=n,min=xs[0],p10=xs[n//10],med=xs[n//2],p90=xs[9*n//10],max=xs[-1],mean=round(st.mean(xs),1))
earn=[e['amt'] for e in ev if e['k']=='earn']; print('earn per shift',q(earn),'distinct values',len(set(earn)))
# hourly: earn / preceding work hours
dec=[e for e in ev if e['k']=='decide']
print('earn by bucket mean',[round(st.mean([e['amt'] for e in ev if e['k']=='earn' and B(e)==b] or [0])) for b in range(nb)])
pays=[e for e in ev if e['k']=='pay']
print('pay places',C(e['place'] for e in pays).most_common(20))
pp=collections.defaultdict(C)
for e in pays: pp[e['place']][e['amt']]+=1
for p,c in sorted(pp.items(),key=lambda x:-sum(x[1].values()))[:12]: print('  prices',p,dict(c.most_common(6)))
# price drift: first vs last 100 payments per place
for p in ['Ramen Hoshi','Izakaya Tsuki','Pan-ya Mugi','Kissa Komorebi']:
    xs=[e['amt'] for e in pays if e['place']==p]; print('  drift',p,'first50 mean',round(st.mean(xs[:50])),'last50 mean',round(st.mean(xs[-50:])))
tram=[e['amt'] for e in ev if e['k']=='tram']; print('tram fares',C(tram))
tot_earn=sum(earn); tot_pay=sum(e['amt'] for e in pays); tot_tram=sum(tram)
print('total earned',tot_earn,'spent at places',tot_pay,'tram',tot_tram)
cat=C()
for e in pays:
    p=e['place']; 
    k='workplace food (Ramen Hoshi)' if p=='Ramen Hoshi' else 'eating out' if p in('Izakaya Tsuki','Pan-ya Mugi') or 'street' in p or 'yatai' in p else 'cafe' if re.search('Kissa|Caf',p) else 'shops' if re.search('Hana|Sakana',p) else 'other:'+p
    cat[k]+=e['amt']
cat['tram']=tot_tram
print('spending categories',[(k,v,f'{v/(tot_pay+tot_tram):.0%}') for k,v in cat.most_common()])
# wallet snapshots
snaps=[(e['real'],e['wallet']) for e in ev if e.get('wallet')]
for e in ev:
    if e['k']=='server':
        m=re.search(r'wallet ¥(\d+)',e['text'])
        if m: snaps.append((e['real'],int(m[1])))
snaps.sort(); print('wallet snapshots',snaps)
# reconstruct
w=None; recon=[]
for e in ev:
    if e.get('wallet') and w is None: w=e['wallet']
    if w is None: continue
    if e['k']=='earn': w+=e['amt']
    if e['k'] in('pay','tram'): w-=e['amt']
    if e['k']=='server' and 'wallet' in e['text']:
        m=int(re.search(r'wallet ¥(\d+)',e['text'])[1]); recon.append((e['real'],w,m)); 
print('recon vs server',recon)
# money claims in stories/reflections
cl=[(e['real'],m) for e in ev if e['k'] in('story','reflect') for m in re.findall(r'¥\s?([\d,]+)',e['body'])]
print('¥ claims in story/reflect',len(cl),C(m for r,m in cl).most_common(10))
print('8,280 claims',sum(1 for r,m in cl if m.startswith('8,280')),'first',next((r for r,m in cl if m.startswith('8,280')),None))
# eat at own workplace
rh=[e for e in dec if e['act']=='eat' and e.get('place')=='Ramen Hoshi']; print('eat decisions at Ramen Hoshi',len(rh),'of eat',sum(e['act']=='eat' for e in dec))
after=0
for e in rh:
    j=e['i']; prev=[x for x in ev[max(0,j-4):j] if x['k']=='earn']
    if prev: after+=1
print(' ...immediately after ending shift there',after)
print(' paid at Ramen Hoshi',sum(1 for e in pays if e['place']=='Ramen Hoshi'),'¥',sum(e['amt'] for e in pays if e['place']=='Ramen Hoshi'))
# travel
arr=[e for e in ev if e['k']=='arrive' and e['mins'] is not None]
print('travel minutes per trip',q([e['mins'] for e in arr]))
bydest=collections.defaultdict(list)
for e in arr: bydest[e['place']].append(e['mins'])
for p,xs in sorted(bydest.items(),key=lambda x:-len(x[1]))[:10]: print('  to',p,len(xs),'median',sorted(xs)[len(xs)//2])
print(' arrivals with 0 mins/none',sum(1 for e in ev if e['k']=='arrive' and not e['mins']))
# decisions whose activity duration < travel time
bad=0;tot=0;exs=[]
for j,e in enumerate(dec):
    if not e.get('hours'): continue
    a=next((x for x in ev[e['i']+1:e['i']+8] if x['k'] in('arrive','decide')),None)
    if a and a['k']=='arrive' and a['mins']:
        tot+=1
        if a['mins']>e['hours']*60: bad+=1; exs.append((e['text'][:90],a['mins']))
print('trips where travel > planned activity length',bad,'of',tot,exs[:3])
# superseded before arrival: decision then next decision before arrive
sup=0
for j in range(len(dec)-1):
    e=dec[j]; nxt=dec[j+1]
    if e.get('place') and e['place'] not in('home',None):
        seg=ev[e['i']+1:nxt['i']]
        if not any(x['k']=='arrive' for x in seg): sup+=1
print('decisions to go somewhere (non-home) never arrived before next decision',sup)
# weather
TXT=[e for e in ev if e['k'] in('reflect','story','plan','speech')]
def tx(e): return (e.get('body') or '')+' '+(e.get('quote') or '')+' '+(e.get('focus') or '')
W={'rain':r'\brain|drizzl|downpour|storm|wet\b|umbrella','sun/clear':r'sunny|sunshine|clear sky|golden|sunset|blue sky','snow':r'\bsnow','cold/winter':r'\bwinter|freez|frost|chilly','heat/summer':r'\bsummer|humid|heat\b|hot day','spring/autumn':r'\bspring\b|cherry blossom|sakura bloom|autumn|fall leaves|\bmaple','month/date':r'january|february|march|april|may\b|june|july|august|september|october|november|december','holiday':r'christmas|new year|obon|golden week|holiday|festival|matsuri|hanami|birthday|anniversary','age/aging':r'\b5[89]\b|\b6\d\b|getting old|older|my age|birthday','week/weekend':r'weekend|this week|last week','year':r'\byear\b|years'}
for k,r in W.items():
    rr=re.compile(r,re.I); row=[]
    for b in range(nb):
        T=[e for e in TXT if B(e)==b]; row.append(round(100*sum(bool(rr.search(tx(e))) for e in T)/max(1,len(T))))
    print('%-12s'%k,row,'total',sum(bool(rr.search(tx(e))) for e in TXT))
for k in ['snow','cold/winter','holiday','age/aging','month/date','spring/autumn','heat/summer']:
    rr=re.compile(W[k],re.I); xs=[tx(e)[:140] for e in TXT if rr.search(tx(e))]; print(' ex',k,len(xs),xs[:3])
rainplan=sum(1 for e in ev if e['k']=='plan' and re.search(r'rain',(e['quote'] or ''),re.I)); print('plan quotes mentioning rain',rainplan,'/',sum(e['k']=='plan' for e in ev))
# refl rain share
print('reflections mentioning rain',sum(1 for e in ev if e['k']=='reflect' and re.search(r'rain',e['body'],re.I)),'/',sum(e['k']=='reflect' for e in ev))
# world events
EVW=r'festival|accident|ambulance|police|arrest|fire\b|crash|siren|tram (broke|delay|late)|closed|new (shop|restaurant|cafe|stall)|opened|election|news'
xs=[(e['real'],e['k'],(e.get('body') or e['text'])[:150]) for e in ev if e['k'] in('reflect','story','speech','plan','decide') and re.search(EVW,(e.get('body') or e['text']),re.I)]
print('world-event words',len(xs),C(m.lower() for e in ev if e['k'] in('reflect','story','speech') for m in re.findall(EVW,(e.get('body') or ''),re.I)).most_common(12))
for x in xs[:8]: print('  ',x)
