import json,collections,re,statistics as st
ev=json.load(open('events.json'))
D=lambda a:(a-240)//1440   # life-day, starts 04:00
WDN=['Mon','Tue','Wed','Thu','Fri','Sat','Sun']
days=collections.defaultdict(lambda:dict(ev=[]))
for i,e in enumerate(ev):
    e['i']=i; d=D(e['abs']); e['day']=d; days[d]['ev'].append(e)
dk=sorted(days); print('days with events',len(dk),'span',dk[-1]-dk[0]+1)
missing=[d for d in range(dk[0],dk[-1]+1) if d not in days]; print('missing days',len(missing))
def hod(a): return ((a%1440)/60)
# sleep episodes
dec=[e for e in ev if e['k']=='decide']
sleeps=[]
for j,e in enumerate(dec):
    if e['act']=='sleep':
        nxt=next((x for x in dec[j+1:] if x['act']!='sleep'),None)
        if nxt: sleeps.append(dict(bed=e['abs'],wake=nxt['abs'],planned=e['hours'],dur=(nxt['abs']-e['abs'])/60,bedtxt=e['wd']+' %02d:%02d'%(e['hh'],e['mm'])))
# merge consecutive sleep decisions: take main sleep = sleep starting 20:00-05:00 
main=[s for s in sleeps if hod(s['bed'])>=20 or hod(s['bed'])<6]
naps=[s for s in sleeps if not(hod(s['bed'])>=20 or hod(s['bed'])<6)]
durs=[s['dur'] for s in main if s['dur']<20]
print('sleep decisions',len(sleeps),'main',len(main),'daytime sleep',len(naps))
def q(xs):
    xs=sorted(xs); n=len(xs)
    return dict(n=n,min=round(xs[0],2),p10=round(xs[n//10],2),med=round(xs[n//2],2),p90=round(xs[9*n//10],2),max=round(xs[-1],2),mean=round(st.mean(xs),2),sd=round(st.pstdev(xs),2))
print('sleep duration (bed->next decision) h',q(durs))
print('planned sleep h',q([s['planned'] for s in main if s['planned']]))
bh=[(hod(s['bed'])+4)%24-4 for s in main]  # relative to midnight
print('bed hour (neg=before midnight)',q(bh))
wh=[hod(s['wake']) for s in main if s['dur']<20]
print('wake hour',q(wh))
print('bed hour histogram',collections.Counter(int(hod(s['bed'])) for s in main).most_common())
print('wake hour histogram',sorted(collections.Counter(int(hod(s['wake'])) for s in main).items()))
print('sleep<4h',sum(d<4 for d in durs),'sleep>10h',sum(d>10 for d in durs),'n',len(durs))
# per-day stats
MEALRX=re.compile(r'breakfast|lunch|dinner|meal|eat|cook|snack|rice|bowl|bento|food|bite|supper|noodle|toast',re.I)
rows=[]
for d in dk:
    E=days[d]['ev']; de=[e for e in E if e['k']=='decide']
    work=[e for e in de if e['act']=='work']
    earn=[e for e in E if e['k']=='earn']
    eat=[e for e in de if e['act']=='eat']
    homeMeal=[e for e in de if e['act'] in('home','stay') and MEALRX.search((e.get('intent') or '')+' '+(e.get('reason') or ''))]
    arr=[e for e in E if e['k']=='arrive']
    places=set(e['place'] for e in arr)|set(e['place'] for e in de if e.get('place') and e['act'] not in('sleep','stay'))
    convs=[e for e in E if e['k']=='tstart']
    plan=[e for e in E if e['k']=='plan']
    wdl=collections.Counter(e['wd'] for e in E).most_common(1)[0][0]
    rows.append(dict(day=d,wd=WDN[(d)%7] if False else wdl,work_h=sum(e['hours'] or 0 for e in work),shifts=len(earn),earned=sum(e['amt'] for e in earn),
        eat_out=len(eat),eat_places=[e['place'] for e in eat],eat_times=[round(hod(e['abs']),1) for e in eat],home_meals=len(homeMeal),places=len(places),
        trips=len(arr),tram=sum(e['k']=='tram' for e in E),convs=len(convs),decisions=len(de),plans=len(plan),
        travel_min=sum(e['mins'] or 0 for e in arr),stay=sum(e['act']=='stay' for e in de),home_dec=sum(e['act']=='home' for e in de)))
json.dump(rows,open('days.json','w'))
full=[r for r in rows if r['decisions']>=8]
print('full days',len(full))
for k in ['work_h','shifts','earned','eat_out','home_meals','places','trips','tram','convs','decisions','travel_min','stay','home_dec']:
    print(k,q([r[k] for r in full]))
off=[r for r in full if r['shifts']==0]; on=[r for r in full if r['shifts']>0]
print('workdays',len(on),'offdays',len(off))
print('off-day weekday',collections.Counter(r['wd'] for r in off))
print('work-day weekday',collections.Counter(r['wd'] for r in on))
for k in ['eat_out','places','trips','convs','travel_min']:
    print(' on/off',k,round(st.mean(r[k] for r in on),2),round(st.mean(r[k] for r in off),2) if off else None)
print('eat-out places',collections.Counter(p for r in full for p in r['eat_places']).most_common())
print('eat hours',sorted(collections.Counter(int(t) for r in full for t in r['eat_times']).items()))
print('plans per day',collections.Counter(r['plans'] for r in rows))
# work time of day
ws=[hod(e['abs']) for e in dec if e['act']=='work']
print('work start hour hist',sorted(collections.Counter(int(x) for x in ws).items()))
# days per weekday totals & avg work by weekday
for w in WDN:
    R=[r for r in full if r['wd']==w]
    if R: print(w,len(R),'work_h',round(st.mean(r['work_h'] for r in R),2),'earned',round(st.mean(r['earned'] for r in R)),'shift days %',round(100*sum(r['shifts']>0 for r in R)/len(R)))
